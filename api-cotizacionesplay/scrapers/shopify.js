/**
 * Helper compartido para tiendas chilenas basadas en Shopify (/search/suggest.json).
 */

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json",
};

function normalizeShopifyUrl(rawUrl, baseUrl) {
  if (!rawUrl) return null;
  if (rawUrl.startsWith("//")) return `https:${rawUrl}`;
  if (rawUrl.startsWith("/")) return `${baseUrl}${rawUrl}`;
  return rawUrl;
}

/**
 * Parsea la respuesta JSON de /search/suggest.json de Shopify.
 */
export function parseShopifySuggestJson(payload, { baseUrl, seller }) {
  const products = payload?.resources?.results?.products;
  if (!Array.isArray(products)) return [];

  return products
    .filter((product) => product && product.available !== false)
    .map((product) => {
      const name = typeof product.title === "string" ? product.title.trim() : "";
      if (!name) return null;

      const numericPrice = Number(product.price ?? product.price_min);
      const price =
        Number.isFinite(numericPrice) && numericPrice > 0
          ? Math.round(numericPrice)
          : null;

      const rawImage = product.image || product.featured_image?.url || null;

      return {
        name,
        seller,
        url: normalizeShopifyUrl(product.url, baseUrl),
        image: normalizeShopifyUrl(rawImage, baseUrl),
        price,
        ...(product.available === true && { availability: "stock" }),
        ...(Number(product.compare_at_price) > price && { normalPrice: Number(product.compare_at_price) }),
        currency: "CLP",
      };
    })
    .filter(Boolean);
}

/**
 * Crea un buscador compatible con server.js para una tienda Shopify.
 */
export function createShopifySearch({ store, label, baseUrl, seller = label }) {
  const searchEndpoint = `${baseUrl}/search/suggest.json`;

  return async function searchShopifyStore(query) {
    try {
      console.log(`🔍 Buscando en ${label}: "${query}"`);

      const params = new URLSearchParams({
        q: query,
        "resources[type]": "product",
        "resources[limit]": "10",
      });

      const url = `${searchEndpoint}?${params.toString()}`;
      const response = await fetch(url, {
        headers: DEFAULT_HEADERS,
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} en búsqueda ${label}`);
      }

      const payload = await response.json();
      const results = parseShopifySuggestJson(payload, { baseUrl, seller });
      const withPrice = results.filter((r) => r.price !== null);

      console.log(
        `✅ ${label}: ${results.length} productos, ${withPrice.length} con precio`
      );

      return {
        store,
        query,
        results,
        scrapedAt: new Date().toISOString(),
        success: true,
      };
    } catch (error) {
      console.error(`❌ Error buscando en ${label}:`, error.message);

      return {
        store,
        query,
        results: [],
        error: error.message,
        scrapedAt: new Date().toISOString(),
        success: false,
      };
    }
  };
}
