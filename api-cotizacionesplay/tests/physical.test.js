import test from "node:test";
import assert from "node:assert/strict";
import {physical,cleanPrices,candidate} from "../services/discovery.js";
import {isRelevantResult} from "../scrapers/queries.js";
import {createPriceUpdater} from "../services/priceUpdater.js";
import {productUrl} from "../scrapers/direct.js";

test("excluye cuentas, claves y descargas también en snapshots anteriores",()=>{
  for(const name of ["Juego digital","Cuenta primaria","GAME KEY CARD","Código de descarga"])
    assert.equal(physical({name}),false);
  const prices=cleanPrices([{store:"psstore",results:[{price:4}]},{store:"sniper",results:[{format:"digital"},{price:20}]}]);
  assert.ok(!physical({name:"Juego",url:"https://example.org/juego-codigo-digital"}));
  assert.deepEqual(prices,[{store:"sniper",bestPrice:20,results:[{price:20}]}]);
});
test("distingue generaciones y valida tiendas físicas",()=>{
  const game={name:"Mario",platform:"Nintendo Switch"};
  assert.ok(!isRelevantResult("Mario Nintendo Switch 2",game));
  assert.ok(isRelevantResult("Mario Nintendo Switch",game));
  assert.ok(!isRelevantResult("Mario PS5",{...game,platform:"Xbox Series X"}));
  assert.ok(productUrl("ripley","https://simple.ripley.cl/juego-ps5-sony-lies-of-p-fisico-sniper-mpm10000700040"));
  assert.ok(productUrl("hites","https://www.hites.com/juego-123.html"));
  assert.throws(()=>productUrl("hites","https://www.hites.com.example.org/juego-123.html"));
});
test("importa preventas disponibles y rechaza códigos en la descripción",()=>{
  const p={title:"Preventa Juego PS5 Ejemplo",handle:"ejemplo",images:[{src:"https://cdn.shopify.com/test"}],variants:[{available:true,price:"29990"}]};
  assert.equal(candidate(p,"bestmart",1).preorder,true);
  assert.equal(candidate({...p,body_html:"Código de descarga"},"bestmart",1),undefined);
});
test("limita a seis juegos y rota las consultas incluso si no hay resultados",async()=>{
  const catalog=Array.from({length:10},(_,id)=>({id,name:"Juego "+id,platform:"PS5"}));
  const storage={getAllGameStates:async()=>new Map(),getGameState:async()=>({})};
  const updater=createPriceUpdater({catalog,storage,stores:[],betweenGamesDelayMs:0});
  const run=()=>updater.updateCatalog({onlyStale:true});
  assert.equal((await run()).results.filter(x=>!x.skipped).length,6);
  assert.equal((await run()).results.filter(x=>!x.skipped).length,4);
});
test("discovery guarda sugerencias físicas sin publicarlas y respeta el intervalo",async()=>{
  const {refreshFeeds}=await import("../services/feeds.js");
  const {pageItems}=await import("../scrapers/bulk.js");
  const {createMemoryStorage}=await import("../db/storage.js");
  const storage=createMemoryStorage();
  const product={title:"Preventa Juego PS5 Prueba",handle:"prueba",images:[{src:"https://cdn.shopify.com/prueba"}],
    variants:[{available:true,price:"35990"}],body_html:"<tr><td>Género</td><td>Aventura</td></tr>"};
  let calls=0;
  const read=async store=>{
    calls++;
    return pageItems(store,JSON.stringify({products:[product,{...product,title:"Juego PS5 Código digital"}]}),Date.now());
  };
  for(let i=0;i<2;i++)await refreshFeeds([],storage,{read,urls:{bestmart:["one"]}});
  assert.equal(calls,1);
  const items=[...(await storage.reviewItems()).values()].filter(v=>v.kind==="candidate");
  assert.equal(items.length,1);
  assert.equal(items[0].game.genre,"Aventura");
  assert.equal((await storage.catalogChanges()).length,0);
});

test("Lider distingue bloqueo explícito, cambio de formato y error temporal",async t=>{
  const {retailStores}=await import("../scrapers/retail.js");
  const store=retailStores.find(s=>s.name==="lider");
  const replies=[
    new Response("",{status:302,headers:{Location:"/blocked?return=search"}}),
    new Response("<html>Sin datos</html>"),
    new Response("",{status:503}),
    new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialData":{"searchResult":{"itemStacks":[]}}}}}</script>')
  ];
  t.mock.method(globalThis,"fetch",async()=>replies.shift());
  const run=platform=>store.search("Demo",{name:"Demo",platform});
  await assert.rejects(run("A"),/Verificación requerida/);
  await assert.rejects(run("A"),/Verificación requerida/);
  await assert.rejects(run("B"),/Formato inesperado/);
  await assert.rejects(run("C"),/503/);
  assert.equal((await run("C")).results.length,0);
});
