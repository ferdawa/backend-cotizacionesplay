/**
 * Falabella Chile — Buscador por nombre de producto.
 *
 * Extrae datos de __NEXT_DATA__ en la página de búsqueda (fetch puro, sin Puppeteer).
 * Devuelve un array con todos los resultados encontrados y sus precios.
 */

const FALABELLA_SEARCH_URL =
  "https://www.falabella.com/falabella-cl/search?Ntt=";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
  "Accept-Language": "es-CL,es;q=0.9,en;q=0.5",
};

/**
 * Extrae el bloque __NEXT_DATA__ del HTML de Falabella.
 */
function extractNextData(html) {
  const marker = '__NEXT_DATA__" type="application/json">';
  const start = html.indexOf(marker);
  if (start === -1) return null;

  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf("</script>", jsonStart);
  if (jsonEnd === -1) return null;

  return JSON.parse(html.slice(jsonStart, jsonEnd));
}

/**
 * Parsea el precio más bajo de un producto Falabella.
 * Los precios vienen como ["69.990"] con puntos de miles.
 */
function parsePrice(pricesArray) {
  if (!pricesArray || pricesArray.length === 0) return null;

  let lowest = null;

  for (const p of pricesArray) {
    if (!p.price || p.price.length === 0) continue;
    // Tomar el primer valor y limpiar puntos de miles
    const raw = p.price[0].replace(/\./g, "");
    const value = parseInt(raw, 10);

    if (value > 0 && (lowest === null || value < lowest.value)) {
      lowest = { value, type: p.type, label: p.label };
    }
  }

  return lowest;
}

/**
 * Busca un juego en Falabella por nombre y retorna resultados con precios.
 *
 * @param {string} query - Nombre del juego + plataforma (ej: "Ghost of Yotei PS5")
 * @returns {Promise<{store: string, results: Array, success: boolean}>}
 */
export async function searchFalabella(query) {
  try {
    console.log(`🔍 Buscando en Falabella: "${query}"`);

    const url = FALABELLA_SEARCH_URL + encodeURIComponent(query);
    const response = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} en búsqueda Falabella`);
    }

    const html = await response.text();
    const nextData = extractNextData(html);

    if (!nextData) {
      throw new Error("No se encontró __NEXT_DATA__ en la respuesta");
    }

    const products = nextData?.props?.pageProps?.results || [];

    if (products.length === 0) {
      console.log(`⚠️  Sin resultados en Falabella para: "${query}"`);
      return {
        store: "falabella",
        query,
        results: [],
        success: true,
      };
    }

    const results = products.map((product) => {
      const prices = Array.isArray(product.prices) ? product.prices : [];
      const bestPrice = parsePrice(prices);
      const normalPrice = parsePrice(prices.filter(p => /normal|regular/i.test(p.label || p.type)))?.value;
      const cardPrice = parsePrice(prices.filter(p => /cmr|tarjeta/i.test(p.label || p.type)))?.value;

      return {
        name: product.displayName || "Sin nombre",
        productId: product.productId,
        seller: product.sellerName || "Falabella",
        brand: product.brand || null,
        url: product.url || null,
        image: product.mediaUrls?.[0] || null,
        price: bestPrice?.value || null,
        priceType: bestPrice?.type || null,
        normalPrice, cardPrice,
        paymentMethod: cardPrice && cardPrice === bestPrice?.value ? "Tarjeta CMR" : undefined,
        currency: "CLP",
      };
    });

    const withPrice = results.filter((r) => r.price !== null);

    console.log(
      `✅ Falabella: ${results.length} productos, ${withPrice.length} con precio`
    );

    return {
      store: "falabella",
      query,
      results,
      scrapedAt: new Date().toISOString(),
      success: true,
    };
  } catch (error) {
    console.error("❌ Error buscando en Falabella:", error.message);

    return {
      store: "falabella",
      query,
      results: [],
      error: error.message,
      scrapedAt: new Date().toISOString(),
      success: false,
    };
  }
}
