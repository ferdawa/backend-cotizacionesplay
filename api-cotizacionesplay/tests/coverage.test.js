import test from "node:test";
import assert from "node:assert/strict";
import {createApp} from "../server.js";
import {createMemoryStorage} from "../db/storage.js";
import {refreshFeeds,gameKey} from "../services/feeds.js";
import {createPriceUpdater} from "../services/priceUpdater.js";
import {physical} from "../services/discovery.js";
import {indexItems, matches,parseHites,offerCondition} from "../scrapers/bulk.js";

const game={id:1,name:"Gotham Knights",platform:"PS5"};
const offer={name:"Gotham Knights PS5",url:"https://fixgames.cl/producto/gotham-knights-ps5/",price:20000};
const entry={store:"fixgames",bestPrice:20000,success:true,results:[offer]};
const token="test".repeat(9);

test("Hites usa el precio abierto, omite agotados y no confunde ediciones o generación",()=>{
  const tile='class="product-tile x" data-gtmselectitem="{&quot;item&quot;:{&quot;item_category&quot;:&quot;Juegos&quot;,&quot;item_id&quot;:123,&quot;item_name&quot;:&quot;Gotham Knights PS5&quot;}}" href="/juego-123.html"><h5 class="price-item sales"><span class="value" content="27990"><div class="oos-tags d-none">SIN STOCK</div><button class="buy-btn" data-ga4="add_to_cart">';
  const items=parseHites(tile+tile+"Sin stock"+tile.replace("<button","<button disabled"));
  assert.equal(items.length,1);
  const index=new Map();
  indexItems(index,"hites",items,1);
  assert.equal(matches(index,game)[0].bestPrice,27990);
  assert.equal(matches(index,{...game,platform:"PS4"}).length,0);
  assert.equal(matches(index,{...game,name:game.name+" Deluxe Edition"}).length,0);
  assert.equal(offerCondition("fixgames","Juego PS4").condition,"unknown");
  assert.equal(offerCondition("sniper","Juego PS4 open box").condition,"used");
});

test("un lote reintenta solo errores transitorios, reutiliza el precio y respeta límites de memoria",async()=>{
  const storage=createMemoryStorage();
  let calls=0,blocked=0;
  const read=async store=>{
    if(store==="abc"){blocked++;throw Error("HTTP 403");}
    if(!calls++)throw Error("HTTP 503");
    return [offer];
  };
  const options={read,delay:0,urls:{abc:["a","b"],fixgames:["c"]}};
  await refreshFeeds([game],storage,{...options,memory:()=>300});
  assert.equal(calls,0);
  const run=await refreshFeeds([game],storage,options);
  assert.equal(run.offers,1);
  assert.equal(calls,2);
  assert.equal(blocked,1);
  const updater=createPriceUpdater({catalog:[game],storage,stores:[{name:"fixgames",search:async()=>{calls++;}}]});
  await updater.updateGame(game);
  assert.equal(calls,2);
  assert.equal((await storage.getGameState(1)).prices.length,1);
});

test("200 títulos únicos, sin claves ni datos internos en la API",async t=>{
  const app=createApp();
  await app.locals.ready;
  const server=app.listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await new Promise(resolve=>server.once("listening",resolve));
  const {data}=await (await fetch("http://127.0.0.1:"+server.address().port+"/api/games")).json();
  assert.equal(new Set(data.map(gameKey)).size,200);
  assert.equal(new Set(data.map(g=>g.id)).size,200);
  assert.ok(data.every(g=>!g.initialOffers && !g.initial && physical(g)));
  assert.ok(data.filter(g=>g.id>=2001).every(g=>g.prices.length && g.prices.every(p=>p.results.every(o=>physical(o)&&o.verifiedAt&&o.url.startsWith("https://")))));
});

test("revisión privada valida y deduplica reportes y publica solo tras aprobación",async t=>{
  const storage=createMemoryStorage();
  const app=createApp({catalog:[game],storage,adminToken:token});
  await app.locals.ready;
  await storage.saveGamePrices(1,[entry],Date.now());
  await storage.saveReview("candidate:test",{kind:"candidate",game:{name:"Otro",platform:"PS5"},offers:[{...entry,results:[{...offer,name:"Otro PS5",verifiedAt:Date.now()}]}]});
  const server=app.listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await new Promise(resolve=>server.once("listening",resolve));
  const base="http://127.0.0.1:"+server.address().port+"/api/";
  const headers={"Content-Type":"application/json",Authorization:"Bearer "+token};
  const send=(path,body)=>fetch(base+path,{method:"POST",headers,body:JSON.stringify(body)});
  assert.equal((await fetch(base+"admin/review")).status,401);
  const report={store:"fixgames",reason:"Sin stock",url:offer.url};
  assert.equal((await send("games/1/report",{...report,url:"otro"})).status,404);
  for(let i=0;i<2;i++)assert.equal((await send("games/1/report",report)).status,202);
  const {items}=await (await fetch(base+"admin/review",{headers})).json();
  assert.equal(items.length,2);
  assert.equal((await send("admin/review",{key:"candidate:test",action:"approve"})).status,200);
  assert.equal((await storage.catalogChanges()).length,1);
  assert.equal((await send("admin/review",{key:"candidate:test",action:"approve"})).status,404);
  assert.equal((await send("admin/review",{key:"report:1:fixgames",action:"dismiss"})).status,200);
});
