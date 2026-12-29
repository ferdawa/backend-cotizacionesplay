import { digitalOffer, exchange } from "./playstation.js";
import { parseProduct } from "./specialty.js";
import { parse } from "node-html-parser";
import { isRelevantResult } from "./queries.js";

const domains = new Map(Object.entries({
  hites: "hites.com", abc: "abc.cl", lider: "lider.cl", spdigital: "spdigital.cl", pcfactory: "pcfactory.cl",
  mathogames: "mathogames.cl", yoshigame: "yoshigame.cl", fixgames: "fixgames.cl",
  falabella: "falabella.com", paris: "paris.cl", sniper: "sniper.cl",
  "8bits": "8-bits.cl", bestmart: "bestmart.cl", todojuegos: "todojuegos.cl",
}));

export function productUrl(store, input) {
  if (typeof input !== "string" || input.length > 2048) throw Error("URL inválida");
  const u = new URL(input);
  const domain = domains.get(store);
  const valid = store === "psstore"
    ? u.hostname === "store.playstation.com" && /^\/es-cl\/product\/[A-Z0-9_-]+\/?$/.test(u.pathname)
    : store === "ripley" ? u.hostname === "simple.ripley.cl" && /^\/[a-z0-9-]+-\w*\d\w*\/?$/i.test(u.pathname)
    : domain
    ? [domain, "www." + domain].includes(u.hostname) && u.pathname.length > 1 &&
      !/^(?:\/search|\/buscar|\/busqueda|\/login|\/admin)(?:\/|$)/i.test(u.pathname)
    : store === "weplay"
    ? ["www.weplay.cl", "weplay.cl"].includes(u.hostname) && /^\/[\w/-]+\.html$/i.test(u.pathname)
    : store === "mercadolibre" && (
      (["www.mercadolibre.cl","mercadolibre.cl"].includes(u.hostname) &&
        /^\/(?:[\w-]+\/)?(?:p|up)\/MLCU?\d+\/?$/i.test(u.pathname)) ||
      (u.hostname === "articulo.mercadolibre.cl" && /^\/MLC-\d+[-\w]*\/?$/i.test(u.pathname))
    );
  if (!valid || u.protocol !== "https:" || u.port || u.username || u.password) throw Error("Ficha inválida");
  const clean = new URL(u.origin + u.pathname);
  if (store === "bestmart" || store === "8bits") clean.hostname = domain;
  if (store === "todojuegos") {
    for (const [key, value] of u.searchParams) {
      if (/^(?:id|codigo|cod|id_producto|idproducto|sku)$/i.test(key) && /^[\w-]+$/.test(value))
        clean.searchParams.set(key, value);
    }
  }
  return clean.href;
}

export async function documentAt(url, raw = false) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(12000) });
  if (!response.ok || response.headers.get("cf-mitigated") === "challenge") {
    await response.body?.cancel();
    const location=response.headers.get("location")||"";
    if(response.headers.get("cf-mitigated")==="challenge" ||
       (response.status>=300 && response.status<400 && /\/(blocked|captcha|challenge|verify|denied)(?:[/?#]|$)/i.test(location)))
      throw Error("Verificación requerida (HTTP "+response.status+")");
    throw Error("HTTP " + response.status);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    if ((bytes += chunk.length) > 3000000) throw Error("Documento demasiado grande");
    chunks.push(chunk);
  }
  const html = Buffer.concat(chunks).toString("utf8");
  if (/cf-chl-|<title>Just a moment/i.test(html)) throw Error("Verificación requerida");
  return raw ? html : parse(html);
}

function price(value) {
  const raw = String(value).trim().replace(/^\$\s*/, "");
  const n = Number(/^\d{1,3}(?:\.\d{3})+$/.test(raw) ? raw.replaceAll(".", "") : raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function readProduct(store, input, game) {
  const url = productUrl(store, input);
  if (store === "psstore") {
    const id = url.split("/").filter(Boolean).pop();
    if ((id.includes("-CUSA") && game.platform !== "PS4") ||
        (id.includes("-PPSA") && game.platform !== "PS5")) throw Error("Título o plataforma incompatible");
    const html = await documentAt(url, true);
    for (const match of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]+?)<\/script>/gi)) {
      let product;
      try { product = JSON.parse(match[1]); } catch { continue; }
      if (product?.["@type"] === "Product")
      {
        const item = digitalOffer(product, url, game, product.offers?.priceCurrency === "USD" ? await exchange() : null);
        const before = html.match(/data-qa="mfeCtaMain#offer\d+#originalPrice"[^>]*>US\$([0-9.]+)/)?.[1];
        if (item.fx && Number(before) > item.originalUSD) item.normalPrice = Math.round(Number(before) * item.fx.rate);
        return item;
      }
    }
    throw Error("Sin precio de compra");
  }
  const root = await documentAt(url);
  const meta = key => root.querySelector('meta[property="' + key + '"],meta[itemprop="' + key + '"]')?.getAttribute("content");
  const matches = name => name && [game.name, ...(game.aliases || [])]
    .some(query => isRelevantResult(name, game, query));
  if (store === "mathogames") {
    const item = parseProduct(root.toString(), url, "Mathogames");
    if (!item) throw Error("Sin stock o precio no disponible");
    if (!matches(item.name)) throw Error("Título o plataforma incompatible");
    return item;
  }
  function offer(name, amount, currency, availability, condition) {
    if (/OutOfStock|SoldOut|Discontinued|out of stock/i.test(availability)) throw Error("Sin stock");
    if (!matches(name)) throw Error("Título o plataforma incompatible");
    if (currency !== "CLP" || !price(amount)) throw Error("Sin precio válido en CLP");
    return { name: name + (/UsedCondition/i.test(condition) ? " (Usado)" : ""),
      price: price(amount), currency, url, availability: /InStock/i.test(availability) ? "stock" : undefined };
  }
  for (const script of root.querySelectorAll('script[type="application/ld+json"]')) {
    let data;
    try { data = JSON.parse(script.rawText); } catch { continue; }
    for (const item of [data].flat().flatMap(x => x?.["@graph"] ?? x)) {
      if (![item?.["@type"]].flat().includes("Product")) continue;
      const o = [item.offers].flat()[0];
      if (o) return offer(item.name, o.price, o.priceCurrency, o.availability, o.itemCondition);
    }
  }
  return offer(meta("og:title") || root.querySelector("h1")?.text.trim(),
    meta("product:price:amount") || meta("price"), meta("product:price:currency") || meta("priceCurrency"),
    meta("product:availability") || meta("availability"));
}

let pauseUntil = 0;
export async function searchMercadoLibre(query) {
  if (Date.now() < pauseUntil) throw Error("Mercado Libre temporalmente restringido");
  let root;
  try {
    root = await documentAt("https://listado.mercadolibre.cl/" + encodeURIComponent(query.trim().replace(/\s+/g, "-")));
  } catch (err) {
    if (/403|429|Verificación/.test(err.message)) pauseUntil = Date.now() + 3600000;
    throw err;
  }
  const results = [];
  for (const card of root.querySelectorAll(".ui-search-layout__item")) {
    const link = card.querySelector("a.poly-component__title, a.ui-search-link");
    const amount = price(card.querySelector(".poly-price__current .andes-money-amount__fraction, .ui-search-price__second-line .andes-money-amount__fraction")?.text);
    if (!link || !amount) continue;
    try {
      results.push({ name: link.text.trim(), url: productUrl("mercadolibre", link.getAttribute("href")), price: amount, currency: "CLP" });
    } catch { /* Ignore ads and off-site links. */ }
  }
  return { store: "mercadolibre", success: true, results };
}
