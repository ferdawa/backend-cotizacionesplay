import { cleanPrices } from "./discovery.js";
import { gameKey } from "./feeds.js";

const reasons=["Precio incorrecto","Sin stock","Enlace roto","Otro juego o edición","Es digital","Estado incorrecto"];

export function diagnostics(catalog,states,stores){
  const counts=new Map(stores.map(s=>[s.name,{store:s.name,games:0,fresh:0}]));
  const keys=new Map();
  const now=Date.now();
  const rows=catalog.map(game=>{
    const key=gameKey(game);
    const duplicate=keys.get(key);
    keys.set(key,game.id);
    const state=states.get(game.id);
    const prices=cleanPrices(state?.prices);
    const current=prices.filter(p=>p.results?.some(o=>o.verifiedAt>=now-86400000));
    const comparable=[];
    for(const p of prices){
      const stats=counts.get(p.store);
      if(stats){stats.games++;if(current.includes(p))stats.fresh++;}
      const valid=p.results?.filter(o=>(o.condition||"new")==="new" && o.price>0);
      if(valid?.length)comparable.push(Math.min(...valid.map(o=>o.price)));
    }
    const low=Math.min(...comparable),high=Math.max(...comparable);
    const suspect=low<3000 || high>180000 || high>low*2.5 || low<state?.priceTrend?.average*0.45;
    return {id:game.id,name:game.name,platform:game.platform,stores:prices.length,newStores:comparable.length,
      fresh:current.length,duplicate,suspect,low,high};
  });
  return {rows,stores:[...counts.values()].sort((a,b)=>a.games-b.games)};
}

export function installReview(app,authorize,catalog,storage,{stores,updater},approve){
  const cooldowns=new Map();
  app.post("/api/games/:id/report",async(req,res)=>{
    const id=Number(req.params.id);
    const {store,reason,url}=req.body||{};
    const game=catalog.find(g=>g.id===id);
    if(!game || !reasons.includes(reason) || !stores.some(s=>s.name===store) ||
      typeof url!=="string" || url.length>2048)return res.sendStatus(400);
    const key="report:"+id+":"+store;
    const now=Date.now();
    if(cooldowns.get(key)>now)return res.sendStatus(202);
    const state=await storage.getGameState(id);
    const offer=cleanPrices(state.prices).find(p=>p.store===store)?.results?.find(o=>o.url===url);
    if(!offer)return res.sendStatus(404);
    const old=(await storage.reviewItems()).get(key);
    if(!old || (old.kind==="closed" && now-old.at>3600000)){
      await storage.saveReview(key,{kind:"report",id,store,reason,url,price:offer.price,at:now});
    }
    cooldowns.set(key,now+600000);
    res.sendStatus(202);
  });
  const path="/api/admin/review";
  app.get(path,authorize,async(req,res)=>{
    const data=diagnostics(catalog,await storage.getAllGameStates(),stores);
    const saved=await storage.reviewItems();
    const items=[...saved].filter(([,v])=>["candidate","report"].includes(v.kind)).map(([key,v])=>({key,...v}));
    res.json({...data,items,batch:saved.get("batch"),running:updater.isUpdatingAll()});
  });
  app.post(path+"/refresh",authorize,async(req,res)=>{
    if(updater.isUpdatingAll())return res.status(409).json({error:"Ya hay un lote en ejecución."});
    const data=diagnostics(catalog,await storage.getAllGameStates(),stores);
    const reports=[...(await storage.reviewItems()).values()].filter(v=>v.kind==="report").map(v=>v.id);
    const targets=new Set([...reports,...data.rows.filter(g=>g.stores<2||g.suspect||!g.fresh).map(g=>g.id)]);
    updater.updateCatalog({targets,reported:new Set(reports),trigger:"review"}).catch(e=>console.error(e.message));
    res.status(202).json({count:targets.size});
  });
  app.post(path,authorize,async(req,res)=>{
    const {key,action}=req.body||{};
    const item=(await storage.reviewItems()).get(key);
    if(!item || !["candidate","report"].includes(item.kind))return res.sendStatus(404);
    if(action==="approve" && item.kind==="candidate"){
      if(catalog.some(g=>gameKey(g)===gameKey(item.game)))return res.status(409).json({error:"Ya existe esta edición y consola."});
      if(!await approve(item))return res.status(409).json({error:"Revisa la ficha o vuelve a intentarlo."});
    }else if(action!=="dismiss")return res.sendStatus(400);
    await storage.saveReview(key,{kind:"closed",at:Date.now()});
    res.json({ok:true});
  });
}
