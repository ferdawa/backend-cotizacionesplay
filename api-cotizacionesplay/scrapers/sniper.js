/**
 * Sniper.cl — Buscador por nombre de producto.
 *
 * Consulta el endpoint JSON de búsqueda predictiva de Shopify
 * (/search/suggest.json) con fetch puro y normaliza productos disponibles.
 */

const SNIPER_BASE_URL = "https://sniper.cl";
const SNIPER_SEARCH_URL = `${SNIPER_BASE_URL}/search/suggest.json`;

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json",
};

function normalizeSniperUrl(rawUrl) {
  if (!rawUrl) return null;
  if (rawUrl.startsWith("//")) return `https:${rawUrl}`;
  if (rawUrl.startsWith("/")) return `${SNIPER_BASE_URL}${rawUrl}`;
  return rawUrl;
}

/**
 * Parsea la respuesta JSON de /search/suggest.json de Sniper.cl.
 */
export function parseSniperSuggestJson(payload) {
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
        seller: "Sniper",
        url: normalizeSniperUrl(product.url),
        image: normalizeSniperUrl(rawImage),
        price,
        currency: "CLP",
      };
    })
    .filter(Boolean);
}

/**
 * Busca un juego en Sniper.cl por nombre y retorna resultados con precios.
 *
 * @param {string} query - Nombre del juego + plataforma (ej: "Spider-Man 2 PS5")
 * @returns {Promise<{store: string, query: string, results: Array, success: boolean}>}
 */
export async function searchSniper(query) {
  try {
    console.log(`🔍 Buscando en Sniper: "${query}"`);

    const params = new URLSearchParams({
      q: query,
      "resources[type]": "product",
      "resources[limit]": "10",
    });

    const url = `${SNIPER_SEARCH_URL}?${params.toString()}`;
    const response = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} en búsqueda Sniper`);
    }

    const payload = await response.json();
    const results = parseSniperSuggestJson(payload);
    const withPrice = results.filter((r) => r.price !== null);

    console.log(
      `✅ Sniper: ${results.length} productos, ${withPrice.length} con precio`
    );

    return {
      store: "sniper",
      query,
      results,
      scrapedAt: new Date().toISOString(),
      success: true,
    };
  } catch (error) {
    console.error("❌ Error buscando en Sniper:", error.message);

    return {
      store: "sniper",
      query,
      results: [],
      error: error.message,
      scrapedAt: new Date().toISOString(),
      success: false,
    };
  }
}
