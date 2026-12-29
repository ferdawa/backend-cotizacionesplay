import {test} from "node:test";
import assert from "node:assert/strict";
import {createSqliteStorage} from "../db/storage.js";
import {googleClientId} from "../services/accounts.js";
import {createApp} from "../server.js";
import {bestEligible,brevo,consume,site} from "../services/mail.js";

test("el ID OAuth se normaliza una vez para la web y para validar la audiencia",()=>{
  const full="123456-example.apps.googleusercontent.com";
  assert.equal(googleClientId(" 123456-example "),full);
  assert.equal(googleClientId(full),full);
  assert.equal(googleClientId("not-a-client-secret"),null);
  assert.equal(googleClientId(""),null);
});

const email="test@example.org",password="long unique passphrase";
async function fixture(t){
  const storage=createSqliteStorage({filePath:":memory:"});
  const mail=[];
  const app=createApp({catalog:[{id:2,name:"Demo",platform:"PS5"}],storage,accounts:{
    send:async(...args)=>{mail.push(args);},clientId:"example.apps.googleusercontent.com",
    verify:async(credential,audience)=>{assert.equal(audience,"example.apps.googleusercontent.com");return JSON.parse(credential);}
  }});
  await app.locals.ready;
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  t.after(async()=>{server.close();await storage.close();});
  function browser(){
    let cookie="",owner;
    return async(action,data={},status=200,origin=site)=>{
      const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/account",{
        method:"POST",headers:{"Content-Type":"application/json","X-CP-Account":"1",Origin:origin,Cookie:cookie},
        body:JSON.stringify({action,owner,...data})
      });
      const raw=await response.text();
      assert.equal(response.status,status,action+" "+raw);
      if(status!==200)return;
      const result=JSON.parse(raw);
      if(result.user)owner=result.user.id;
      const set=response.headers.getSetCookie();
      for(const h of set){
        assert.match(h,/HttpOnly; Secure; SameSite=Lax/);
        const pair=h.split(";")[0],prefix=pair.split("=")[0]+"=";
        cookie=[...cookie.split("; ").filter(c=>c && !c.startsWith(prefix)),pair].join("; ");
      }
      return result;
    };
  }
  return {browser,storage,mail,run:app.locals.alerts.run};
}

test("cuenta propia sincroniza sin mezclar usuarios, recupera y revoca sesiones",async t=>{
  const {browser,mail}=await fixture(t);
  const a=browser(),b=browser(),c=browser();
  await a("state",{},403,"https://other.example");
  await a("register",{email,password:"short"},400);
  const initial=await a("register",{email,password});
  assert.equal(initial.user.verified,false);
  assert.ok(!JSON.stringify(initial).includes(password));
  const verify=mail[0][2].split("#confirmar=")[1].split("\n")[0];
  await c("verify",{key:verify},401);
  await a("verify",{key:verify});
  await a("verify",{key:verify},400);
  await a("favorite",{id:2,favorite:true});
  await b("login",{email,password:"wrong long password"},401);
  const second=await b("login",{email,password});
  assert.deepEqual(second.user.favorites,[2]);
  await b("favorite",{id:2,favorite:false});
  assert.deepEqual((await a("state")).user.favorites,[]);
  await b("logout");
  assert.equal((await b("state")).user,null);
  await b("login",{email,password});
  await c("register",{email:"someone@example.org",password});
  await c("import",{ids:[2,4,0]});
  await c("favorite",{id:2,favorite:true,owner:initial.user.id},409);
  assert.deepEqual((await a("state")).user.favorites,[]);
  await a("forgot",{email});
  await new Promise(resolve=>setImmediate(resolve));
  const key=mail.at(-1)[2].split("#recuperar=")[1].split("\n")[0];
  await a("reset",{key,password:password+"2"});
  await a("reset",{key,password},400);
  assert.equal((await b("state")).user,null);
  await b("login",{email,password:password+"2"});
});

test("Google exige un nonce, evita vinculación automática y admite registro",async t=>{
  const {browser,mail}=await fixture(t);
  const a=browser(),b=browser();
  const google=async(client,address,status=200)=>{
    const {nonce}=await client("challenge");
    const credential=JSON.stringify({nonce,sub:"google-"+address,email:address,email_verified:true});
    return client("google",{credential},status);
  };
  await a("google",{credential:"bad"},400);
  const first=await google(a,"tester@gmail.com");
  assert.ok(first.user.verified);
  assert.equal((await google(b,"tester@gmail.com")).user.id,first.user.id);
  await a("logout");await b("logout");
  await a("register",{email,password});
  await google(b,email,409);
  await a("verify",{key:mail[0][2].split("#confirmar=")[1].split("\n")[0]});
  await google(a,email);
  const linked=await google(b,email);
  assert.ok(linked.user.google && linked.user.password);
});

test("alertas optativas se envían una vez por cruce, se pueden cancelar y respetan cuotas",async t=>{
  const {browser,storage,mail,run}=await fixture(t);
  const a=browser();
  await a("register",{email,password});
  const target={id:2,target:30000,mail:true};
  await a("target",target,403);
  await a("verify",{key:mail[0][2].split("#confirmar=")[1].split("\n")[0]});
  await a("target",target);
  const price=amount=>storage.saveGamePrices(2,[{store:"sniper",results:[{name:"Demo",price:amount,verifiedAt:Date.now()}]}]);
  await price(30000); await Promise.all([run(),run()]);await run();
  assert.equal(mail.length,2);
  await price(31000);await run();
  await price(29000);await run();
  assert.equal(mail.length,3);
  const key=mail.at(-1)[2].split("#cancelar=")[1];
  await browser()("unsubscribe",{key});
  assert.deepEqual((await a("state")).user.mailIds,[]);
  await price(35000);await run();await price(28000);await run();
  assert.equal(mail.length,3);
  assert.ok(await consume(storage.accountQuery,"test",1,86400000));
  assert.ok(!await consume(storage.accountQuery,"test",1,86400000));
});

test("los correos solo usan precios físicos nuevos y recientes",()=>{
  const now=Date.now();
  const results=[{name:"Juego digital"},{condition:"refurbished"},{condition:"unknown"},{condition:"used"},
    {verifiedAt:now-86400000},{price:26000}].map(o=>({name:"Demo",price:10000,verifiedAt:now,...o}));
  assert.equal(bestEligible([{store:"example",results}],now).price,26000);
});

test("transporta correo de texto solo por la API de Brevo configurada",async t=>{
  assert.equal(brevo({}),null);
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    assert.equal(url,"https://api.brevo.com/v3/smtp/email");
    assert.equal(opts.headers["api-key"],"test-key");
    assert.equal(JSON.parse(opts.body).textContent,"demo");
    return Response.json({messageId:"test"});
  });
  await brevo({BREVO_SENDER_EMAIL:email,BREVO_API_KEY:"test-key"})(email,"test","demo");
});
