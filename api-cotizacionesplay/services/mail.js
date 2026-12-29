import {createHash,randomBytes} from "node:crypto";
import {cleanPrices} from "./discovery.js";

export const token=()=>randomBytes(32).toString("base64url");
export const digest=value=>createHash("sha256").update(value).digest("hex");
export const site="https://frontend-cotizacionesplay.mrlokendero.workers.dev";
const day=86400000;

export function brevo(env=process.env){
  const key=env.BREVO_API_KEY,from=env.BREVO_SENDER_EMAIL;
  if(!key||!from)return null;
  return async(email,subject,textContent)=>{
    const response=await fetch("https://api.brevo.com/v3/smtp/email",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"api-key":key,"Content-Type":"application/json",accept:"application/json"},
      body:JSON.stringify({sender:{name:"Cotizaciones Play",email:from},to:[{email}],subject,textContent})
    });
    if(!response.ok)throw Error("Correo no aceptado");
  };
}

// Persistent fixed windows, with separate capacity for account recovery and offers.
export async function consume(query,key,limit,period){
  const time=Date.now(),end=(Math.floor(time/period)+1)*period;
  const rows=await query("INSERT INTO cp_limits(bucket,hits,expires) VALUES ($1,1,$2) "+
    "ON CONFLICT(bucket) DO UPDATE SET hits=cp_limits.hits+1 WHERE cp_limits.hits<$3 RETURNING hits",
    [digest(key+":"+end),end,limit]);
  return rows.length===1;
}

export function bestEligible(prices,now=Date.now()){
  const offers=cleanPrices(prices).flatMap(p=>(p.results||[]).map(o=>({...o,store:p.store})));
  return offers.filter(o=>o.price>0 && o.verifiedAt<=now && now-o.verifiedAt<day &&
    (o.currency||"CLP")==="CLP" && (!o.condition || o.condition==="new") &&
    (!o.conditionLabel || o.conditionLabel==="Nuevo")).sort((a,b)=>a.price-b.price)[0];
}

export function createMailAlerts(storage,catalog,send){
  const query=storage.accountQuery;
  let running=null,timer=null;
  async function processAlerts(){
    if(!query)return;
    const now=Date.now();
    await query("DELETE FROM cp_limits WHERE expires<=$1",[now]);
    await query("DELETE FROM cp_tokens WHERE expires<=$1",[now]);
    if(!send)return;
    const games=new Map(catalog.map(g=>[g.id,g]));
    const ids=await query("SELECT DISTINCT game_id FROM cp_preferences WHERE mail=1",[]);
    const money=p=>"$"+Number(p).toLocaleString("es-CL");
    for(const {game_id:id} of ids){
      const game=games.get(id);
      if(!game)continue;
      const best=bestEligible((await storage.getGameState(id)).prices,now);
      if(!best)continue;
      // Only a fresh, higher observation rearms the alert. A failed lookup never does.
      await query("UPDATE cp_preferences SET notified=0 WHERE game_id=$1 AND notified=1 AND target<$2",[id,best.price]);
      const entries=await query("SELECT p.owner_id,p.target,u.email FROM cp_preferences p JOIN cp_users u ON u.id=p.owner_id "+
        "WHERE p.game_id=$1 AND p.mail=1 AND p.notified=0 AND p.target>=$2 AND u.verified=1 ORDER BY p.owner_id LIMIT 200",[id,best.price]);
      for(const entry of entries){
        if(!await consume(query,"mail-alert",200,day))return;
        const stop=token(),hash=digest(stop);
        const claim=await query("UPDATE cp_preferences SET notified=1,unsubscribe=$1 WHERE owner_id=$2 AND game_id=$3 "+
          "AND target=$4 AND mail=1 AND notified=0 RETURNING game_id",[hash,entry.owner_id,id,entry.target]);
        if(!claim.length)continue;
        try{
          await send(entry.email,"Cotizaciones Play · Precio objetivo alcanzado",
            [game.name+" · "+game.platform,"Copia física nueva a "+money(best.price)+" en "+best.store+".",
             "Tu objetivo era "+money(entry.target)+". Confirma el stock y el precio en la tienda.",
             site+"/juego/"+id,"","Desactivar esta alerta por correo: "+site+"/#cancelar="+stop].join("\n"));
        }catch{
          await query("UPDATE cp_preferences SET notified=0 WHERE unsubscribe=$1",[hash]);
          console.warn("Alerta de precio aplazada.");
          return;
        }
      }
    }
  }
  function run(){
    if(!running)running=processAlerts().finally(()=>{running=null;});
    return running;
  }
  function schedule(){
    if(!query || timer)return;
    timer=setTimeout(()=>{
      timer=null;
      if(running){schedule();return;}
      run().catch(()=>console.warn("Revisión de alertas aplazada."));
    },2000);
    timer.unref?.();
  }
  return {run,schedule};
}
