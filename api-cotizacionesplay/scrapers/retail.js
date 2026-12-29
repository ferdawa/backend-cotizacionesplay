import { documentAt, productUrl } from "./direct.js";

import { isRelevantResult } from "./queries.js";

export function parseABC(root) {
  const cards = root.querySelectorAll(".lp-product-tile");
  if (!cards.length) throw Error("Sin catálogo de ABC");
  return cards.flatMap(card => {
    const anchor = card.querySelector("a.link");
    const name = anchor?.text.trim();
    const amount = card.querySelector(".js-internet-price .price-value") || card.querySelector(".js-normal-price .price-value");
    const price = Number(amount?.text.replace(/[^\d]/g, ""));
    if (!name || !anchor.getAttribute("href") || !price || !/PS[45]|PlayStation\s*[45]|Switch|Xbox/i.test(name) || /agotado|sin stock/i.test(card.text)) return [];
    try {
      const url = productUrl("abc", new URL(anchor.getAttribute("href"), "https://www.abc.cl").href);
      const normalPrice = Number(card.querySelector(".js-normal-price .price-value")?.text.replace(/[^\d]/g, ""));
      return [{ name, price, normalPrice, url, currency: "CLP", seller: "ABC" }];
    } catch { return []; }
  });
}

export function parseLider(root) {
  const data = root.querySelector("#__NEXT_DATA__");
  if (!data){
    if(/captcha|access denied|robot or human|verifica que eres humano|acceso denegado/i.test(root.text))
      throw Error("Verificación requerida en Lider");
    throw Error("Formato inesperado en Lider: falta __NEXT_DATA__");
  }
  const stacks = JSON.parse(data.rawText).props?.pageProps?.initialData?.searchResult?.itemStacks;
  if (!Array.isArray(stacks)) throw Error("Formato inesperado en Lider");
  return stacks.flatMap(stack => stack.items || []).flatMap(item => {
    const { name, canonicalUrl, sellerName } = item;
    const price = item.priceInfo?.currentPrice?.price ?? item.price;
    if (!name || !canonicalUrl || !Number.isSafeInteger(price) || price <= 0 ||
        (item.availabilityStatusV2?.value || item.availabilityStatus) !== "IN_STOCK" ||
        !/PS\s*[45]|PlayStation\s*[45]|Switch|Xbox/i.test(name)) return [];
    try {
      const url = productUrl("lider", new URL(canonicalUrl, "https://www.lider.cl").href);
      return [{ name, price, url, currency: "CLP", availability: "stock", seller: sellerName || "Lider" }];
    } catch { return []; }
  });
}

// One small catalog per platform per hour. Do not retry challenges per title.
function catalogSearch(store, address, parseItems) {
  const cache = new Map();
  return async (_, game) => {
    const url = address(game.platform);
    let cached = cache.get(url);
    if (!cached || cached.until < Date.now()) {
      cached = { until: Date.now() + 3600000, items: documentAt(url).then(parseItems) };
      cache.set(url, cached);
      cached.items.catch(error=>{
        if(/HTTP 5\d\d|timeout|timed out|fetch failed/i.test(error.message) && cache.get(url)===cached) cache.delete(url);
      });
    }
    const results = (await cached.items).filter(item =>
      [game.name, ...(game.aliases || [])].some(term => isRelevantResult(item.name, game, term)));
    return { store, success: true, direct: true, results };
  };
}

export const retailStores = [
  { name: "abc", once: true, search: catalogSearch("abc",
    () => "https://www.abc.cl/tecnologia/mundo-gamer/juegos/", parseABC) },
  { name: "lider", once: true, search: catalogSearch("lider",
    platform => "https://www.lider.cl/search?q=juego%20" + encodeURIComponent(platform), parseLider) },
  ...["pcfactory", "spdigital", "ripley"].map(name => ({ name, manualOnly: true, once: true,
    async search() { return { store: name, success: true, results: [] }; } })),
];
