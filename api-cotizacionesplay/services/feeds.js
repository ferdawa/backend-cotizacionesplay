import { feeds, readFeed, matches, indexItems, canonical } from "../scrapers/bulk.js";
import { cleanPrices } from "./discovery.js";

const hour=3600000;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const blocked=message=>/403|429|restri|cloudflare|verificaci/i.test(message);
export const transient=message=>/HTTP 5\d\d|timeout|timed out|fetch failed|ECONNRESET/i.test(message);
export const gameKey=g=>g.platform+":"+canonical(g.name);

// Persist only the cursor and timestamps. Never keep response bodies between pages.
export async function refreshFeeds(catalog,storage,{read=readFeed,urls=feeds,delay=450,
    memory=()=>process.memoryUsage.rss()/1048576,health=new Map(),backoff=new Map(),waiting=()=>false}={}){
  const saved=await storage.reviewItems();
  const cursor=saved.get("cursor")||{};
  const index=new Map();
  const start=Date.now();
  let pages=0,peak=memory();
  const order=Object.keys(urls).sort((a,b)=>(cursor[a]?.next||0)-(cursor[b]?.next||0)
    || urls[a].length-urls[b].length);
  for(const store of order){
    if(pages>=16)break;
    const state=cursor[store]??={page:0,next:0};
    if(state.blockedUntil>Date.now())backoff.set(store,state.blockedUntil);
    if(state.next>Date.now() || backoff.get(store)>Date.now())continue;
    let count=0;
    for(;state.page<urls[store].length;state.page++){
      if(waiting() || memory()>285 || Date.now()-start>90000 || pages>=16)break;
      const url=urls[store][state.page];
      if(pages++ && delay)await pause(delay);
      try{
        let items;
        try{items=await read(store,url);}
        catch(err){
          if(blocked(err.message)||!transient(err.message)||memory()>285)throw err;
          if(delay)await pause(2*delay);
          items=await read(store,url);
        }
        indexItems(index,store,items,Date.now());
        count+=items.length;
        peak=Math.max(peak,memory());
        health.set(store,{store,status:count?"Con precios":"Sin resultados",count,checked:Date.now(),game:"Catálogo"});
      }catch(err){
        const block=blocked(err.message);
        state.next=Date.now()+(block?12:2)*hour;
        if(block){state.blockedUntil=state.next;backoff.set(store,state.next);}
        health.set(store,{store,status:block?"Bloqueo":"Error",checked:Date.now(),game:"Catálogo",count});
        break;
      }
    }
    if(state.page===urls[store].length){
      state.page=0;
      state.next=Date.now()+24*hour;
    }else if(!state.next || state.next<=Date.now()){
      state.next=Date.now()+hour;
      break;
    }
  }
  if(!pages)return saved.get("batch");
  const states=await storage.getAllGameStates();
  const links=await storage.linkedStores();
  let games=0,offers=0;
  for(const game of catalog.slice()){
    const found=matches(index,game);
    if(!found.length)continue;
    const old=states.get(game.id)||{};
    const prices=cleanPrices(old.prices);
    const changed=found.filter(p=>!links.has(game.id+":"+p.store) &&
      !prices.some(o=>o.store===p.store && o.results?.some(r=>r.verifiedAt>=p.results[0].verifiedAt)));
    if(!changed.length || !catalog.includes(game))continue;
    const rest=prices.filter(p=>!changed.some(c=>c.store===p.store));
    const verified=Math.max(...changed.map(p=>p.results[0].verifiedAt));
    await storage.saveGamePrices(game.id,[...rest,...changed],old.lastUpdate||0,changed,verified);
    games++;offers+=changed.length;
  }
  const known=new Set(catalog.map(gameKey));
  let slots=25-[...saved.values()].filter(v=>v.kind==="candidate").length;
  for(const [key,bucket] of [...index].sort((a,b)=>b[1].size-a[1].size)){
    if(slots<=0)break;
    const game=[...bucket.values()].find(o=>o.game)?.game;
    if(!game || known.has(key) || saved.has("candidate:"+key) || game.name.length>120 ||
      (!game.preorder && bucket.size<2 && game.source!=="bestmart"))continue;
    await storage.saveReview("candidate:"+key,{kind:"candidate",game,offers:matches(index,game)});
    slots--;
  }
  const summary={games,offers,pages,peakMiB:Math.round(peak),at:Date.now()};
  await storage.saveReview("cursor",cursor);
  await storage.saveReview("batch",summary);
  return summary;
}
