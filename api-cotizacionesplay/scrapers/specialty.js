import { isRelevantResult } from "./queries.js";

async function request(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response;
}

function plain(value) {
  return value.replace(/<[^>]*>/g, "").replace(/&#0*39;|&#8217;/g, "'")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").trim();
}

function searchTerm(query) {
  return query.replace(/\s+PS[45]$/i, "").replace(/:/g, "").trim();
}

export function parseProduct(html, url, seller) {
  const title = html.match(/<h1 class="h1"[^>]*>(.*?)<\/h1>/is);
  if (!title) return null;
  const name = plain(title[1]);
  const product = html.slice(title.index).split("<article")[0];
  let price;
  let transferPrice;
  if (seller === "Mathogames") {
    if (!/itemprop="availability" href="https?:\/\/schema.org\/(?:InStock|PreOrder)"/i.test(product)) return null;
    price = Number(product.match(/itemprop="price" content="(\d+)"/)?.[1]);
    if (/Por Transferencia Bancaria/i.test(product)) {
      transferPrice = price;
      const card = product.match(/Con tarjeta<\/p>\s*<span[^>]*>\$\s*([\d.]+)/i);
      price = Number(card?.[1].replace(/\./g, ""));
    }
  } else {
    for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
      let data;
      try { data = JSON.parse(block[1]); } catch { continue; }
      const offer = data.offers;
      if (offer?.priceCurrency === "CLP" && /\/(InStock|PreOrder)$/.test(offer.availability)) {
        price = Number(offer.price);
        break;
      }
    }
  }
  if (!Number.isSafeInteger(price) || price <= 0) return null;
  return { name, url, price, seller, currency: "CLP",
    ...(transferPrice > 0 && { transferPrice, paymentMethod: "Tarjeta" }) };
}

function prestashop(store, seller, endpoint) {
  return async (query, game) => {
    const search = new URL(endpoint);
    search.searchParams.set("s", searchTerm(query));
    const html = await (await request(search)).text();
    const urls = new Set();
    for (const card of html.matchAll(/<article class="product-miniature[\s\S]*?<\/article>/gi)) {
      const href = card[0].match(/<a href="([^"]+)" class="thumbnail product-thumbnail"/)?.[1];
      if (!href) continue;
      const link = new URL(href, search);
      if (link.origin !== search.origin) continue;
      const slug = link.pathname.replace(/-/g, " ");
      if (game.platform && !slug.toLowerCase().includes(game.platform.toLowerCase())) continue;
      if (!isRelevantResult(slug, game, query)) continue;
      urls.add(link.href);
    }
    const results = [];
    for (const url of [...urls].slice(0, 3)) {
      const product = parseProduct(await (await request(url)).text(), url, seller);
      if (product) results.push(product);
    }
    return { store, query, results, success: true, scrapedAt: new Date().toISOString() };
  };
}

export const searchMathogames = prestashop("mathogames", "Mathogames", "https://www.mathogames.cl/buscar");
export const searchYoshiGame = prestashop("yoshigame", "YoshiGame", "https://yoshigame.cl/v2/busqueda?controller=search");

export async function searchFixGames(query) {
  const url = new URL("https://fixgames.cl/wp-json/wc/store/v1/products");
  url.searchParams.set("search", searchTerm(query));
  const items = await (await request(url)).json();
  const results = items.filter(item => item.is_in_stock && item.prices?.currency_code === "CLP"
    && item.categories?.some(category => /^juegos-ps[45]$/.test(category.slug)))
    .map(item => ({
      name: plain(item.name), seller: "Fix Games", url: item.permalink,
      availability: "stock",
      normalPrice: Number(item.prices.regular_price) / 10 ** item.prices.currency_minor_unit,
      price: Number(item.prices.price) / 10 ** item.prices.currency_minor_unit,
      currency: "CLP", image: item.images?.[0]?.src,
    })).filter(item => Number.isSafeInteger(item.price) && item.price > 0);
  return { store: "fixgames", query, results, success: true, scrapedAt: new Date().toISOString() };
}
