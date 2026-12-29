import { parse } from "node-html-parser";
import { candidate, physical } from "../services/discovery.js";
import { documentAt, productUrl } from "./direct.js";
import { parseABC,parseLider } from "./retail.js";
import { detectItemCondition, hasIncompatibleEdition } from "./queries.js";

export function canonical(title) {
  return title.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()
    .replace(/\b(sniper(?:\s*game|cl)?|juego fisico|fisico|sellado|usado|seminuevo|reacondicionado|playstation hits|europeo|importado|europa|america|japan import|latam|usa|lat|eu|eur|ntsc|pal)\b(?=[\s\-().|]*$)/g,"")
    .replace(/\b(?:nintendo\s+switch\s*2?|switch\s*2?|nsw2?|sw2|ps\s*[45]|playstation\s*[45]|xbox one|xbox series x)\b/g," ")
    .replace(/^\s*(?:preventa |juego |sony |activision |playstation )+/,"")
    .replace(/\b(?:juego fisico|fisico|sellado|usado|seminuevo|reacondicionado|edicion estandar|estandar|standard edition|snipercl|sniper game)\b/g,"")
    .replace(/\b(ii|iii|iv|v|vi|vii|viii|ix)\b/g,n=>({ii:2,iii:3,iv:4,v:5,vi:6,vii:7,viii:8,ix:9})[n])
    .replace(/\(us\)|[- ]+eu[- ]*$/g,"")
    .replace(/[^a-z0-9]/g,"");
}
export function platformOf(title) {
  const match=title.match(/\b(nintendo switch\s*2?|switch\s*2?|nsw2?|sw2|xbox series x|xbox one|ps\s*[45]|playstation [45])\b/ig);
  if(!match) return null;
  const values=match.map(p=>/xbox/i.test(p)?(/one/i.test(p)?"Xbox One":"Xbox Series X"):
    /switch|nsw|sw2/i.test(p)?(/2/.test(p)?"Nintendo Switch 2":"Nintendo Switch"):"PS"+p.at(-1));
  return new Set(values).size===1?values[0]:null;
}

export function parseHites(html) {
  if(!html.includes("data-gtmselectitem=")) throw Error("Formato de Hites no reconocido");
  const results=[];
  for(const tile of html.split('class="product-tile ').slice(1)){
    try{
      const encoded=tile.match(/data-gtmselectitem="([^"]+)"/)?.[1];
      if(!encoded) continue;
      const {item}=JSON.parse(encoded.replaceAll("&quot;",'"'));
      if(!/^(video)?juegos$/i.test(item.item_category))continue;
      const path=tile.match(/href="(\/[^"]+\.html)"/)?.[1];
      const price=Number(tile.match(/<h5 class="price-item sales[^"]*">[\s\S]{0,600}?class="value" content="(\d+)"/)?.[1]);
      const buy=tile.match(/<button\b[^>]*\bbuy-btn\b[^>]*>/i)?.[0];
      const visible=tile.slice(0,10000).replace(/<div class="oos-tags d-none">[\s\S]{0,450}?<\/div>/gi,"");
      if(!price || !path || !path.includes(item.item_id) || !buy || !buy.includes("add_to_cart") ||
         /\sdisabled\b|d-none/i.test(buy) || /sin stock|agotado/i.test(visible))continue;
      const seller=tile.match(/&quot;marketplace&quot;:&quot;([^&]{1,70})&quot;/i)?.[1]||"Hites";
      results.push({name:parse(item.item_name).text,url:productUrl("hites","https://www.hites.com"+path),price,currency:"CLP",seller});
    }catch{continue;}
  }
  return results;
}

export function pageItems(store,html,now) {
  if(store==="hites")return parseHites(html);
  if(store==="abc")return parseABC(parse(html));
  if(store==="lider")return parseLider(parse(html));
  if(store==="fixgames")return JSON.parse(html).filter(p=>p.is_in_stock && p.prices?.currency_code==="CLP" && p.categories?.some(c=>/^juegos-ps[45]$/.test(c.slug)))
    .map(p=>({name:parse(p.name).text+" "+(/usado/i.test(p.short_description||"")?"Usado":""),
      url:productUrl(store,p.permalink),price:Number(p.prices.price)/10**p.prices.currency_minor_unit,
      seller:"Fix Games",currency:"CLP",availability:"stock"}));
  const products=JSON.parse(html).products;
  return products.map(p=>{
    const game=candidate(p,store,now);
    if(!game)return null;
    const {initial,...info}=game;
    return {...initial.results[0],game:info};
  }).filter(Boolean);
}

export function offerCondition(store,name){
  const detected=detectItemCondition(name);
  if(store==="fixgames" && detected.condition==="new" && !/\b(sellado|nuevo)\b/i.test(name))
    return {condition:"unknown",conditionLabel:"Por confirmar"};
  return detected;
}

export function indexItems(index,store,items,now) {
  for(const raw of items){
    const {game,...offer}=raw;
    const platform=game?.platform||platformOf(offer.name);
    if(!platform || (game && platformOf(offer.name)!==platform) || !physical(offer) || !Number.isInteger(offer.price) || offer.price<1000 || !offer.url)continue;
    const key=platform+":"+canonical(game?.name||offer.name);
    if(!index.has(key))index.set(key,new Map());
    const bucket=index.get(key);
    const result={...offer,grouped:true,...offerCondition(store,offer.name),verifiedAt:now,format:"physical"};
    const existing=bucket.get(store);
    if(!existing || (result.condition==="new" && existing.result.condition!=="new") ||
      (result.condition===existing.result.condition && result.price<existing.result.price))bucket.set(store,{game,result});
  }
}

export function matches(index,game) {
  const found=new Map();
  for(const name of [game.name,...(game.aliases||[])]){
    for(const [store,{result}] of index.get(game.platform+":"+canonical(name))||[]){
      if(!found.has(store) && !hasIncompatibleEdition(result.name,game,name))found.set(store,{store,success:true,results:[result],bestPrice:result.price});
    }
  }
  return [...found.values()];
}

export const feeds={
  bestmart:["https://bestmart.cl/collections/videojuegos-1/products.json?limit=150"],
  sniper:Array.from({length:15},(_,i)=>"https://sniper.cl/products.json?limit=150&page="+(i+1)),
  "8bits":Array.from({length:18},(_,i)=>"https://www.8-bits.cl/products.json?limit=150&page="+(i+1)),
  hites:Array.from({length:5},(_,i)=>"https://www.hites.com/tecnologia/videojuegos/controles-y-juegos/"+(i?"?sz=36&start="+36*i:"")),
  abc:["https://www.abc.cl/tecnologia/mundo-gamer/juegos/"],
  lider:["PS5","PS4","Nintendo Switch","Xbox Series X"].map(p=>"https://www.lider.cl/search?q=juego%20"+encodeURIComponent(p)),
  fixgames:[38,39].map(id=>"https://fixgames.cl/wp-json/wc/store/v1/products?per_page=100&stock_status=instock&category="+id)
};

const hitesCache=new Map();
export async function readFeed(store,url) {
  const items=pageItems(store,await documentAt(url,true),Date.now());
  if(store==="hites")hitesCache.set(url,{items,at:Date.now()});
  return items;
}

export async function searchHites(query,game){
  const index=new Map();
  for(const url of feeds.hites){
    if(Date.now()-(hitesCache.get(url)?.at||0)>6*3600000){
      if(url!==feeds.hites[0]){
        if(process.memoryUsage.rss()>285*1048576)throw Error("Catálogo parcial de Hites");
        await new Promise(resolve=>setTimeout(resolve,450));
      }
      await readFeed("hites",url);
    }
    const {items,at}=hitesCache.get(url);
    indexItems(index,"hites",items,at);
  }
  return {store:"hites",success:true,direct:true,results:matches(index,game)[0]?.results||[]};
}
