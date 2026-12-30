import {scrypt,timingSafeEqual} from "node:crypto";
import {OAuth2Client} from "google-auth-library";
import {consume,token,digest,site,mailReady} from "./mail.js";

const hour=3600000;
const day=24*hour;
const cookie="__Host-cp";
const validToken=v=>typeof v==="string" && /^[\w-]{43}$/.test(v);
const emailOf=v=>typeof v==="string" && v.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())?v.trim().toLowerCase():"";
const getCookie=(req,name)=>req.get("cookie")?.split(/;\s*/).find(v=>v.startsWith(name+"="))?.slice(name.length+1);
function setCookie(res,name,value,age){
  res.append("Set-Cookie",name+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+age);
}
function fail(status,message){throw Object.assign(new Error(message),{publicStatus:status});}
const deny=()=>fail(401,"Inicia sesión nuevamente.");
const slow=()=>fail(429,"Demasiados intentos. Inténtalo más tarde.");
const invalid=()=>fail(400,"Revisa los datos ingresados.");
const expired=()=>fail(400,"Este enlace venció o ya se usó. Solicita otro.");
let hashing=false;
async function passwordHash(password,salt=token()){
  if(typeof password!=="string"||password.length<12||password.length>128)
    fail(400,"Usa una contraseña de 12 a 128 caracteres.");
  if(hashing || process.memoryUsage.rss()>350*1048576)fail(503,"Servidor ocupado. Inténtalo en unos segundos.");
  hashing=true;
  try{
    const hash=await new Promise((resolve,reject)=>scrypt(password,salt,64,{N:16384,r:8,p:5},
      (err,key)=>err?reject(err):resolve(key)));
    return salt+"."+hash.toString("base64url");
  }finally{hashing=false;}
}

export function googleClientId(value=process.env.GOOGLE_CLIENT_ID){
  const id=value?.trim()||"";
  if(/^\d+-[\w-]+$/.test(id))return id+".apps.googleusercontent.com";
  return /^[\w-]+\.apps\.googleusercontent\.com$/.test(id)?id:null;
}

const google=new OAuth2Client();
async function verifyGoogle(idToken,audience){
  return (await google.verifyIdToken({idToken,audience})).getPayload();
}

export function installAccounts(app,{storage,catalog,send,alerts,clientId=googleClientId(),
  verify=verifyGoogle,origin=site}){
  const query=storage.accountQuery;
  const one=async(sql,...args)=>(await query(sql,args))[0];
  const userByEmail=email=>one("SELECT * FROM cp_users WHERE email=$1",email);
  const settings={clientId:clientId||null,get mailAvailable(){return mailReady(send);}};
  async function sendLink(user,type){
    if(!mailReady(send) || !await consume(query,"link:"+user.id,3,hour) || !await consume(query,"mail-auth",70,day))return false;
    const reset=type==="reset";
    const key=token();
    await query("INSERT INTO cp_tokens(digest,purpose,owner_id,version,expires) VALUES ($1,$2,$3,$4,$5)",
      [digest(key),type,user.id,user.version,Date.now()+(reset?hour/2:day)]);
    try{
      const subject=reset?"Restablecer contraseña":"Confirmar correo";
      await send(user.email,subject+" · Cotizaciones Play",
        subject+" en Cotizaciones Play\n\n"+origin+"/#"+(reset?"recuperar":"confirmar")+"="+key+
        "\n\nEl enlace vence en "+(reset?"30 minutos":"24 horas")+". Si no lo solicitaste, ignora este correo.");
      return true;
    }catch{
      await query("DELETE FROM cp_tokens WHERE digest=$1",[digest(key)]);
      return false;
    }
  }
  async function issue(res,user){
    const value=token();
    await query("INSERT INTO cp_tokens(digest,purpose,owner_id,version,expires) VALUES ($1,'session',$2,$3,$4)",
      [digest(value),user.id,user.version,Date.now()+30*day]);
    setCookie(res,cookie,value,30*86400);
  }
  async function profile(res,user,info){
    if(!user)return res.json({...settings,user:null});
    const rows=await query("SELECT game_id,favorite,target,mail FROM cp_preferences WHERE owner_id=$1",[user.id]);
    const favorites=[],targets={},mailIds=[];
    for(const row of rows){
      if(!catalog.some(g=>g.id===row.game_id))continue;
      if(row.favorite)favorites.push(row.game_id);
      if(row.target)targets[row.game_id]=row.target;
      if(row.mail)mailIds.push(row.game_id);
    }
    res.json({...settings,info,user:{id:user.id,email:user.email,verified:!!user.verified,google:!!user.google_sub,
      password:!!user.password_hash,favorites,targets,mailIds}});
  }
  async function endpoint(req,res){
    res.set("Cache-Control","private, no-store");
    if(req.get("Origin")!==origin || req.get("X-CP-Account")!=="1" || !req.is("application/json"))
      return res.sendStatus(403);
    if(!query)return res.json({unavailable:true,user:null});
    const {action,email:raw,password,credential,key,id,target,mail,favorite}=req.body||{};
    const email=emailOf(raw);
    const session=getCookie(req,cookie);
    const now=Date.now();
    const user=validToken(session) ? await one("SELECT u.* FROM cp_users u JOIN cp_tokens t ON t.owner_id=u.id "+
      "WHERE t.purpose='session' AND t.digest=$1 AND t.expires>$2 AND t.version=u.version",digest(session),now):null;
    if(action==="state")return profile(res,user);
    if(action==="logout"){
      if(validToken(session))await query("DELETE FROM cp_tokens WHERE digest=$1",[digest(session)]);
      setCookie(res,cookie,"",0);
      return profile(res,null);
    }
    if(action==="unsubscribe"){
      if(!validToken(key))expired();
      const changed=await one("UPDATE cp_preferences SET mail=0,unsubscribe=NULL WHERE unsubscribe=$1 RETURNING game_id",digest(key));
      if(!changed)expired();
      return profile(res,user,"Alerta por correo desactivada.");
    }
    if(["register","login","forgot","reset","google","challenge"].includes(action)){
      if(!await consume(query,"auth",90,60000))slow();
      if(!await consume(query,"source:"+(req.get("CF-Connecting-IP")||req.ip),30,60000))slow();
    }
    if(["register","login","forgot"].includes(action)){
      if(!email)invalid();
      if(!await consume(query,"email:"+email,10,15*60000))slow();
      const existing=await userByEmail(email);
      if(action==="forgot"){
        if(!mailReady(send))fail(503,"El servicio de correo aún no está configurado.");
        if(existing?.password_hash)sendLink(existing,"reset").catch(()=>{});
        return res.json({info:"Si la cuenta usa contraseña, recibirás un enlace para cambiarla."});
      }
      if(action==="register"){
        const encoded=await passwordHash(password);
        const created=await one("INSERT INTO cp_users(id,email,password_hash,version) VALUES ($1,$2,$3,$4) "+
          "ON CONFLICT DO NOTHING RETURNING *",token(),email,encoded,token());
        if(!created)fail(409,"No se pudo registrar. Intenta iniciar sesión o recuperar la contraseña.");
        await issue(res,created);
        const sent=mailReady(send) && await sendLink(created,"verify");
        return profile(res,created,sent?"Revisa tu correo para activar las alertas.":"Cuenta creada. Las alertas por correo requieren confirmar tu dirección.");
      }
      const stored=existing?.password_hash;
      const result=await passwordHash(password,stored?.split(".")[0]);
      if(!stored || !timingSafeEqual(Buffer.from(result),Buffer.from(stored)))fail(401,"Correo o contraseña incorrectos.");
      await issue(res,existing);
      return profile(res,existing);
    }
    if(action==="reset" || action==="verify"){
      if(!validToken(key))expired();
      if(action==="verify" && !user)fail(401,"Inicia sesión con la cuenta que quieres confirmar y vuelve a abrir el enlace.");
      const ticket=await one("SELECT * FROM cp_tokens WHERE digest=$1 AND purpose=$2 AND expires>$3",digest(key),action,now);
      if(!ticket || (action==="verify" && user.id!==ticket.owner_id))expired();
      const hash=action==="reset"?await passwordHash(password):null;
      if(!await one("DELETE FROM cp_tokens WHERE digest=$1 AND expires>$2 RETURNING owner_id",digest(key),Date.now()))expired();
      if(hash){
        const changed=await one("UPDATE cp_users SET password_hash=$1,version=$2,verified=1 WHERE id=$3 AND version=$4 RETURNING id",
          hash,token(),ticket.owner_id,ticket.version);
        if(!changed)expired();
        setCookie(res,cookie,"",0);
        return profile(res,null,"Contraseña actualizada. Inicia sesión.");
      }
      await query("UPDATE cp_users SET verified=1 WHERE id=$1",[user.id]);
      return profile(res,{...user,verified:1},"Correo confirmado.");
    }
    if(action==="challenge" && clientId){
      const nonce=token();
      setCookie(res,"__Host-cp-google",nonce,600);
      return res.json({nonce});
    }
    if(action==="google" && clientId){
      const nonce=getCookie(req,"__Host-cp-google");
      if(!validToken(nonce)||typeof credential!=="string"||credential.length>8192)invalid();
      const claims=await verify(credential,clientId).catch(()=>null);
      if(!claims?.sub||claims.nonce!==nonce||claims.email_verified!==true||!emailOf(claims.email))
        fail(401,"Google no pudo verificar tu cuenta. Vuelve a intentarlo.");
      if(!await consume(query,"nonce:"+nonce,1,day))invalid();
      setCookie(res,"__Host-cp-google","",0);
      const address=emailOf(claims.email);
      const authoritative=address.endsWith("@gmail.com")||!!claims.hd;
      let member=await one("SELECT * FROM cp_users WHERE google_sub=$1",claims.sub);
      if(user){
        if(user.email!==address || !user.verified || (member && member.id!==user.id))
          fail(409,"Para vincular Google usa la misma dirección confirmada de tu cuenta.");
        member=await one("UPDATE cp_users SET google_sub=$1 WHERE id=$2 AND google_sub IS NULL RETURNING *",claims.sub,user.id);
      }else if(!member){
        member=await one("INSERT INTO cp_users(id,email,google_sub,verified,version) VALUES ($1,$2,$3,$4,$5) "+
          "ON CONFLICT DO NOTHING RETURNING *",token(),address,claims.sub,Number(authoritative),token());
      }
      if(!member || member.email!==address)fail(409,"Ingresa con tu contraseña y vincula Google desde Mi cuenta.");
      if(!user)await issue(res,member);
      return profile(res,member,user?"Google vinculado.":"Sesión iniciada con Google.");
    }
    if(!user)deny();
    if(req.body.owner!==user.id)fail(409,"La sesión cambió. Actualiza la página.");
    if(action==="resend" && !user.verified){
      if(!await sendLink(user,"verify"))fail(429,"No se pudo enviar. Inténtalo más tarde.");
      return profile(res,user,"Revisa tu correo para confirmar la dirección.");
    }
    if(action==="import"){
      if(!await consume(query,"import:"+user.id,5,hour))slow();
      if(!Array.isArray(req.body.ids)||req.body.ids.length>1000)invalid();
      for(const n of new Set(req.body.ids)){
        if(catalog.some(g=>g.id===n))await query("INSERT INTO cp_preferences(owner_id,game_id,favorite) VALUES ($1,$2,1) "+
          "ON CONFLICT(owner_id,game_id) DO UPDATE SET favorite=1",[user.id,n]);
      }
      return profile(res,user,"Favoritos de este navegador incorporados.");
    }
    if(!catalog.some(g=>g.id===id))invalid();
    if(action==="favorite" && typeof favorite==="boolean"){
      await query("INSERT INTO cp_preferences(owner_id,game_id,favorite) VALUES ($1,$2,$3) "+
        "ON CONFLICT(owner_id,game_id) DO UPDATE SET favorite=excluded.favorite",[user.id,id,Number(favorite)]);
    }else if(action==="target" && (target===null || (Number.isSafeInteger(target) && target>0 && target<=999999999))){
      if(mail && (!mailReady(send)||!user.verified))fail(403,"Confirma tu correo para recibir alertas.");
      const enabled=Number(!!target && mail===true);
      await query("INSERT INTO cp_preferences(owner_id,game_id,target,mail) VALUES ($1,$2,$3,$4) "+
        "ON CONFLICT(owner_id,game_id) DO UPDATE SET target=excluded.target,mail=excluded.mail,notified=0,unsubscribe=NULL "+
        "WHERE cp_preferences.target IS NULL OR excluded.target IS NULL OR cp_preferences.target<>excluded.target OR cp_preferences.mail<>excluded.mail",
        [user.id,id,target,enabled]);
      if(enabled)alerts.schedule();
    }else invalid();
    return profile(res,user);
  }
  app.post("/api/account",async(req,res)=>{
    try{await endpoint(req,res);}
    catch(e){
      if(e.publicStatus)return res.status(e.publicStatus).json({error:e.message});
      console.error("Error de cuenta",e.code||e.name);
      res.status(500).json({error:"No se pudo completar la operación."});
    }
  });
}
