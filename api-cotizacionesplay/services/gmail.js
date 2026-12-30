import {createCipheriv,createDecipheriv,createHash,randomBytes} from "node:crypto";
import {OAuth2Client} from "google-auth-library";
import {consume,site,token} from "./mail.js";
import {googleClientId} from "./accounts.js";

const scope="https://www.googleapis.com/auth/gmail.send";
export const callback="https://backend-cotizacionesplay-fklg.onrender.com/api/admin/gmail/callback";
const address=/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9.-]+\.[a-z]{2,63}$/i;

export function rawEmail(from,to,subject,body){
  if(!address.test(from)||!address.test(to)||/[\r\n]/.test(from+to+subject))throw Error("Dirección no válida");
  const encode=s=>Buffer.from(s,"utf8").toString("base64");
  const headers=[
    "From: Cotizaciones Play <"+from+">","To: <"+to+">",
    "Subject: =?UTF-8?B?"+encode(subject)+"?=",
    "MIME-Version: 1.0","Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64","",
    encode(body.replace(/\r?\n/g,"\r\n")).match(/.{1,76}/g).join("\r\n")
  ];
  return Buffer.from(headers.join("\r\n")).toString("base64url");
}

// Bind the stored grant to this OAuth application and the configured sender.
// A database backup alone does not provide access to the mailbox.
function vault(secret,clientId,sender){
  const key=createHash("sha256").update("cp-gmail-v1:"+secret).digest();
  const aad=Buffer.from(clientId+"\n"+sender);
  const b64=data=>data.toString("base64url");
  return {
    seal(value){
      const iv=randomBytes(12);
      const cipher=createCipheriv("aes-256-gcm",key,iv);
      cipher.setAAD(aad);
      const data=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
      return [iv,data,cipher.getAuthTag()].map(b64).join(".");
    },
    open(value){
      const [iv,data,tag]=value.split(".").map(part=>Buffer.from(part,"base64url"));
      const cipher=createDecipheriv("aes-256-gcm",key,iv);
      cipher.setAAD(aad);
      cipher.setAuthTag(tag);
      return Buffer.concat([cipher.update(data),cipher.final()]).toString("utf8");
    }
  };
}

export function gmailSender(storage,{env=process.env,makeClient=(...args)=>new OAuth2Client(...args)}={}){
  const id=googleClientId(env.GOOGLE_CLIENT_ID);
  const secret=env.GOOGLE_CLIENT_SECRET?.trim();
  const sender=env.GMAIL_SENDER_EMAIL?.trim().toLowerCase()||"";
  const query=storage.accountQuery;
  const configured=!!(query && id && secret && address.test(sender));
  const box=configured && vault(secret,id,sender);
  const create=()=>makeClient(id,secret,callback);
  let client=null,pending=null;
  function activate(refresh_token){
    client=create();
    client.setCredentials({refresh_token});
  }
  async function load(){
    if(!configured)return;
    const [row]=await query("SELECT grant_data FROM cp_gmail WHERE slot=1",[]);
    if(row){
      try{activate(box.open(row.grant_data));}
      catch{console.warn("Gmail requiere volver a autorizar el remitente.");}
    }
  }
  async function send(email,subject,text){
    if(!client)throw Error("Gmail desconectado");
    const raw=rawEmail(sender,email,subject,text);
    try{
      const {data}=await client.request({url:"https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        method:"POST",data:{raw},timeout:12000,retry:false});
      if(!data?.id)throw Error("Mensaje no aceptado");
    }catch(error){
      if(error.response?.data?.error==="invalid_grant" || error.response?.status===401){
        client=null;
        await query("DELETE FROM cp_gmail WHERE slot=1",[]);
      }
      // The auth library can include tokens and message bodies in its errors.
      throw Error("No se pudo enviar por Gmail");
    }
  }
  send.available=()=>!!client;

  function install(app,authorize){
    const path="/api/admin/gmail";
    app.get(path,authorize,(req,res)=>res.json({configured,connected:!!client,sender,callback}));
    app.post(path+"/connect",authorize,async(req,res)=>{
      if(!configured)return res.status(409).json({error:"Configura el cliente de Google y el remitente en Render."});
      const auth=create();
      const {codeVerifier,codeChallenge}=await auth.generateCodeVerifierAsync();
      const state=token();
      pending={codeVerifier,state,expires:Date.now()+600000};
      res.json({url:auth.generateAuthUrl({access_type:"offline",prompt:"consent",login_hint:sender,
        scope:["openid","email",scope],state,code_challenge:codeChallenge,code_challenge_method:"S256"})});
    });
    app.get(path+"/callback",async(req,res)=>{
      res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'"});
      const finish=(ok)=>res.redirect(303,site+"/admin#gmail-"+(ok?"ok":"error"));
      const grant=pending;
      if(!grant || grant.state!==req.query.state || grant.expires<=Date.now())return finish(false);
      pending=null;
      if(typeof req.query.code!=="string")return finish(false);
      try{
        const auth=create();
        const {tokens}=await auth.getToken({code:req.query.code,codeVerifier:grant.codeVerifier});
        if(!tokens.refresh_token || !tokens.id_token || !tokens.scope?.split(" ").includes(scope))return finish(false);
        const ticket=await auth.verifyIdToken({idToken:tokens.id_token,audience:id});
        const claims=ticket.getPayload();
        if(claims?.email_verified!==true || claims.email?.toLowerCase()!==sender)return finish(false);
        await query("INSERT INTO cp_gmail(slot,grant_data) VALUES (1,$1) ON CONFLICT(slot) DO UPDATE SET grant_data=excluded.grant_data",
          [box.seal(tokens.refresh_token)]);
        activate(tokens.refresh_token);
        return finish(true);
      }catch{return finish(false);}
    });
    app.post(path+"/test",authorize,async(req,res)=>{
      if(!client)return res.status(409).json({error:"Conecta Gmail primero."});
      if(!await consume(query,"gmail-test",3,3600000))return res.status(429).json({error:"Límite de pruebas por hora alcanzado."});
      try{
        await send(sender,"Cotizaciones Play · Prueba de correo","Gmail aceptó la configuración de Cotizaciones Play. Ya puedes probar una alerta de precio.");
        res.json({ok:true});
      }catch{res.status(502).json({error:"Gmail rechazó el envío. Revisa la API y vuelve a conectar la cuenta."});}
    });
    app.delete(path,authorize,async(req,res)=>{
      pending=null;
      await query("DELETE FROM cp_gmail WHERE slot=1",[]);
      client=null;
      res.json({ok:true});
    });
  }
  return {load,send,install};
}
