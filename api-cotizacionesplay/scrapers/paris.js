/**
 * Paris.cl — Buscador por nombre de producto.
 *
 * Consulta la página de búsqueda con fetch puro y extrae los productos
 * desde el bloque JSON-LD (Schema.org ItemList) embebido en el HTML.
 */

const PARIS_SEARCH_URL = "https://www.paris.cl/search?q=";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
  "Accept-Language": "es-CL,es;q=0.9,en;q=0.5",
};

function normalizeParisUrl(rawUrl) {
  if (!rawUrl) return null;
  if (rawUrl.startsWith("//")) return `https:${rawUrl}`;
  if (rawUrl.startsWith("/")) return `https://www.paris.cl${rawUrl}`;
  return rawUrl;
}

function parseOfferPrice(offers) {
  const offerList = Array.isArray(offers) ? offers : offers ? [offers] : [];
  let best = null;

  for (const offer of offerList) {
    const numeric = Number(offer?.price ?? offer?.lowPrice);
    if (Number.isFinite(numeric) && numeric > 0) {
      const value = Math.round(numeric);
      if (best === null || value < best.value) {
        best = {
          value,
          currency: offer?.priceCurrency || "CLP",
          url: offer?.url || null,
          seller: offer?.seller?.name || null,
        };
      }
    }
  }

  return best;
}

/**
 * Extrae productos desde los bloques JSON-LD de la página de resultados de Paris.
 */
export function parseParisSearchHtml(html) {
  if (!html || typeof html !== "string") return [];

  const scriptRegex =
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const results = [];
  let match;

  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;

    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      continue;
    }

    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    for (const block of candidates) {
      const itemList =
        block?.mainEntity?.itemListElement || block?.itemListElement;
      if (!Array.isArray(itemList)) continue;

      for (const entry of itemList) {
        const product = entry?.item || entry;
        const name = (product?.name || entry?.name || "").trim();
        if (!name) continue;

        const bestOffer = parseOfferPrice(product?.offers);
        const rawImage = Array.isArray(product?.image)
          ? product.image[0]
          : product?.image;

        results.push({
          name,
          seller: bestOffer?.seller || "Paris",
          url: normalizeParisUrl(product?.url || bestOffer?.url),
          image: normalizeParisUrl(rawImage),
          price: bestOffer?.value ?? null,
          currency: bestOffer?.currency || "CLP",
        });
      }
    }
  }

  return results;
}

/**
 * Busca un juego en Paris.cl por nombre y retorna resultados con precios.
 *
 * @param {string} query - Nombre del juego + plataforma (ej: "Spider-Man 2 PS5")
 * @returns {Promise<{store: string, query: string, results: Array, success: boolean}>}
 */
export async function searchParis(query) {
  try {
    console.log(`🔍 Buscando en Paris: "${query}"`);

    const url = PARIS_SEARCH_URL + encodeURIComponent(query);
    const response = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} en búsqueda Paris`);
    }

    const html = await response.text();
    const results = parseParisSearchHtml(html);
    const withPrice = results.filter((r) => r.price !== null);

    console.log(
      `✅ Paris: ${results.length} productos, ${withPrice.length} con precio`
    );

    return {
      store: "paris",
      query,
      results,
      scrapedAt: new Date().toISOString(),
      success: true,
    };
  } catch (error) {
    console.error("❌ Error buscando en Paris:", error.message);

    return {
      store: "paris",
      query,
      results: [],
      error: error.message,
      scrapedAt: new Date().toISOString(),
      success: false,
    };
  }
}
