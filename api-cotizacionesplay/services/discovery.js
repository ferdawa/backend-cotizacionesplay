export const platforms=["PS5","PS4","Nintendo Switch","Nintendo Switch 2","Xbox Series X","Xbox One"];
export const excluded=/\b(digital(?:es)?|descargable|cuenta|primaria|secundaria|c[oó]digo|download|voucher|key card|game.key|dlc|gift card|licencia|steam key)\b/i;
export function digitalLink(url){
  if(!url) return false;
  try {return excluded.test(decodeURIComponent(new URL(url).pathname).replace(/[-_]/g," "));}
  catch {return false;}
}
export function physical(o){
  return o && !digitalLink(o.url) && !o.originalUSD && !o.fx && o.format!=="digital" && !excluded.test(o.name||"");
}
export function cleanPrices(prices=[]){
  return prices.filter(p=>p.store!=="psstore").map(p=>{
    if(!Array.isArray(p.results))return p;
    const results=p.results.filter(physical);
    return results.length===p.results.length?p:{...p,results,bestPrice:Math.min(...results.map(o=>o.price))};
  }).filter(p=>p.results?p.results.length:physical(p));
}
export const key=g=>(g.name+g.platform).normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g,"");
const domains={sniper:"sniper.cl",bestmart:"bestmart.cl","8bits":"www.8-bits.cl"};
export function candidate(p,store,time){
  if(!p?.title || !Array.isArray(p.variants) || !p.images?.length)return;
  const title=p.title.trim(), v=p.variants.find(x=>x.available);
  if(!v || digitalLink("https://example.org/"+p.handle) || !domains[store] || !/^[\w-]+$/.test(p.handle) || !p.images[0]?.src?.startsWith("https://"))return;
  const price=Number(v.price);
  if(!Number.isInteger(price)||price<5000||price>140000)return;
  const body=(p.body_html||"").replace(/<[^>]*>/g," ");
  if(excluded.test(title+" "+(v.title||"")) || /game.?key.?card|código de descarga|download code|juego digital|solo código/i.test(body) ||
    /hori|control|pad\b|volante|joy.?con|open box|usado|cargador|estuche|aud[ií]fono|cable|figura|amiibo|consola|headset|accesorio|case\b|pouch|joystick|protector|mando|memoria|adaptador|bundle|soporte|lente|funda/i.test(title))return;
  const match=title.match(/\b(nintendo switch 2|nintendo switch|xbox series x|xbox one|ps[45]|playstation [45])\b/i);
  if(!match)return;
  const platform=platforms.find(s=>s.toLowerCase()===match[0].toLowerCase().replace("playstation ","ps"));
  const name=title.replace(match[0],"").replace(/^(preventa\s+)?juego\s+/i,"").replace(/(-\s*)?sniper$/i,"").replace(/^[\s-]+|[\s-]+$/g,"").replace(/\s+/g," ");
  if(!name || !platform || !/^[a-zA-Z0-9]/.test(name))return;
  const preorder=/preventa|pre-order|reserva/i.test(title+" "+(p.tags||[]).join(" "));
  const offer={name:title,price,verifiedAt:time,condition:"new",format:"physical",currency:"CLP",
    seller:store,url:"https://"+domains[store]+"/products/"+p.handle,...(!preorder&&{availability:"stock"})};
  return {...specs(p.body_html||""),name,platform,image:p.images[0].src,preorder,source:store,product:p.handle,firstSeen:time,
    initial:{store,success:true,results:[offer],bestPrice:price}};
}

// Solo altas recientes de la colección de videojuegos. Un fallo no bloquea las cotizaciones.
export async function discover(catalog,ids,storage){
  if(!storage.saveCatalogEntry || catalog.length>=150)return;
  const response=await fetch("https://bestmart.cl/collections/videojuegos-1/products.json?limit=150",
    {signal:AbortSignal.timeout(10000)});
  if(!response.ok) return;
  let bytes=0;
  const chunks=[];
  for await(const chunk of response.body){
    bytes+=chunk.length;
    if(bytes>3500000) return;
    chunks.push(chunk);
  }
  const now=Date.now();
  let count=0;
  for(const p of JSON.parse(Buffer.concat(chunks)).products){
    const published=Date.parse(p.published_at);
    if(!(published<=now && (now-published<7*86400000 || /^preventa /i.test(p.title))) || p.product_type!=="Videojuegos" ||
       !/^(preventa )?juego /i.test(p.title)) continue;
    const g=candidate(p,"bestmart",now);
    if(!g || (g.releaseDate && Date.parse(g.releaseDate)<now && now-published>=7*86400000) || g.name.length>120 || !/^[a-zA-Z0-9]/.test(g.name) ||
      catalog.some(x=>key(x)===key(g) || x.product===g.product))continue;
    const id=100000000+Number(String(p.id).slice(-8));
    if(!Number.isSafeInteger(id)||ids.has(id))continue;
    ids.add(id);
    const {initial,...record}=g;
    await storage.saveCatalogEntry({...record,id});
    catalog.push({...record,id});
    await storage.saveGamePrices(id,[initial],now);
    if(++count>=3 || catalog.length>=150)break;
  }
}

export function specs(html=""){
  const result={};
  const fields=new Map(Object.entries({"género":"genre","desarrollador":"developer","editor":"publisher","distribuidor":"publisher",
    "modo de juego":"players","jugadores":"players","idiomas":"languages","idioma":"languages","clasificación":"rating","fecha de lanzamiento":"releaseDate"}));
  for(const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)){
    const cells=[...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m=>m[1].replace(/<[^>]*>/g,"").replace(/&amp;/g,"&").replace(/\s+/g," ").trim());
    const field=fields.get(cells[0]?.toLowerCase().replace(/:$/,""));
    if(!field || !cells[1] || cells[1].length>70)continue;
    if(field!=="releaseDate") result[field]=cells[1];
    else{
      const match=cells[1].toLowerCase().replace(/ de /g," ").match(/^(\d{1,2})[ ./-](\w+)[ ./-](20\d\d)$/);
      if(!match)continue;
      const month=Number(match[2])||"enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" ").indexOf(match[2])+1;
      const date=match[3]+"-"+String(month).padStart(2,"0")+"-"+match[1].padStart(2,"0");
      if(Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date))result.releaseDate=date;
    }
  }
  return result;
}
