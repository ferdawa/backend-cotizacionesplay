import {test} from "node:test";
import assert from "node:assert/strict";
import {OAuth2Client} from "google-auth-library";
import {createApp} from "../server.js";
import {createSqliteStorage} from "../db/storage.js";
import {gmailSender,rawEmail,callback} from "../services/gmail.js";
import {site} from "../services/mail.js";

const adminToken="test-token-".repeat(4);
const sender="sender@example.org";
const env={GOOGLE_CLIENT_ID:"123-test",GOOGLE_CLIENT_SECRET:"fake-secret",GMAIL_SENDER_EMAIL:sender};
const scope="https://www.googleapis.com/auth/gmail.send";

test("mensaje Gmail MIME en UTF-8 con una sola dirección",()=>{
  const raw=rawEmail(sender,"user@example.org","Aviso · $20.000","Bajó el precio\nRevisa tu alerta");
  const [headers,content]=Buffer.from(raw,"base64url").toString().split("\r\n\r\n");
  assert.match(headers,/To: <user@example.org>/);
  assert.equal(Buffer.from(content,"base64").toString(),"Bajó el precio\r\nRevisa tu alerta");
  assert.throws(()=>rawEmail(sender,"a@example.org,b@example.org","a","b"));
  assert.throws(()=>rawEmail(sender,"a@example.org\r\nBcc: b@example.org","a","b"));
});

test("flujo de Gmail para administradores, autorización, envío, persistencia y desconexión",async t=>{
  const storage=createSqliteStorage({filePath:":memory:"});
  const sent=[];
  let address="wrong@example.org";
  function makeClient(...args){
    const client=new OAuth2Client(...args);
    client.getToken=async({code,codeVerifier})=>{
      assert.equal(code,"demo");
      assert.ok(codeVerifier);
      return {tokens:{id_token:"identity",refresh_token:"private-refresh",scope}};
    };
    client.verifyIdToken=async({audience})=>{
      assert.equal(audience,"123-test.apps.googleusercontent.com");
      return {getPayload:()=>({email_verified:true,email:address})};
    };
    client.request=async request=>{
      assert.equal(client.credentials.refresh_token,"private-refresh");
      assert.equal(request.url,"https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
      sent.push(Buffer.from(request.data.raw,"base64url").toString());
      return {data:{id:"message"}};
    };
    return client;
  }
  const app=createApp({catalog:[{id:2,name:"Demo",platform:"PS5"}],storage,adminToken,accounts:{gmail:{env,makeClient}}});
  await app.locals.ready;
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  t.after(async()=>{server.close();await storage.close();});
  const base="http://127.0.0.1:"+server.address().port+"/api/";
  const admin=(path="",method="GET")=>fetch(base+"admin/gmail"+path,{method,headers:{Authorization:"Bearer "+adminToken}});
  const account=async body=>(await fetch(base+"account",{method:"POST",headers:{"Content-Type":"application/json","X-CP-Account":"1",Origin:site},body:JSON.stringify(body)})).json();
  assert.equal((await fetch(base+"admin/gmail")).status,401);
  assert.equal((await account({action:"state"})).mailAvailable,false);
  const connect=async()=>{
    const url=new URL((await (await admin("/connect","POST")).json()).url);
    assert.equal(url.origin,"https://accounts.google.com");
    assert.equal(url.searchParams.get("redirect_uri"),callback);
    assert.equal(url.searchParams.get("scope"),"openid email "+scope);
    assert.equal(url.searchParams.get("code_challenge_method"),"S256");
    assert.ok(!url.href.includes(env.GOOGLE_CLIENT_SECRET));
    return url.searchParams.get("state");
  };
  const finish=async state=>(await fetch(base+"admin/gmail/callback?code=demo&state="+state,{redirect:"manual"})).headers.get("location");
  assert.match(await finish("unknown"),/gmail-error/);
  assert.match(await finish(await connect()),/gmail-error/);
  address=sender;
  const state=await connect();
  assert.match(await finish(state),/gmail-ok/);
  assert.match(await finish(state),/gmail-error/);
  const publicState=await account({action:"state"});
  assert.equal(publicState.mailAvailable,true);
  assert.ok(!JSON.stringify(publicState).includes(sender));
  assert.equal((await admin("/test","POST")).status,200);
  assert.equal(sent.length,1);
  assert.ok(sent[0].includes("To: <"+sender+">"));
  const stored=await storage.accountQuery("SELECT * FROM cp_gmail",[]);
  assert.ok(!JSON.stringify(stored).includes("private-refresh"));
  const restored=gmailSender(storage,{env,makeClient});
  await restored.load();
  assert.ok(restored.send.available());
  const wrong=gmailSender(storage,{env:{...env,GMAIL_SENDER_EMAIL:"other@example.org"},makeClient});
  await wrong.load();
  assert.ok(!wrong.send.available());
  await account({action:"register",email:"user@example.org",password:"long-password-01"});
  assert.ok(sent[1].includes("To: <user@example.org>"));
  assert.equal((await admin("","DELETE")).status,200);
  assert.equal((await account({action:"state"})).mailAvailable,false);
  assert.equal((await admin("/test","POST")).status,409);
});
