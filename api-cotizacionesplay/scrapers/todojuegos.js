/**
 * TodoJuegos.cl — Buscador por nombre de producto.
 *
 * Consulta el endpoint AJAX interno (buscador_ajax.asp) con fetch puro,
 * parsea la tabla HTML de resultados y filtra por plataforma si corresponde.
 */

const TODOJUEGOS_SEARCH_URL =
  "https://www.todojuegos.cl/Productos/buscador_ajax.asp?consulta=";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "text/html, */*; q=0.8",
  Referer: "https://www.todojuegos.cl/",
};

const PLATFORM_PATTERNS = {
  PS5: /\/Productos\/PS5\/|PlayStation\s*5|\bPS5\b/i,
  PS4: /\/Productos\/PS4\/|PlayStation\s*4|\bPS4\b/i,
};

function normalizeUrl(rawUrl) {
  if (!rawUrl) return null;
  if (rawUrl.startsWith("//")) return `https:${rawUrl}`;
  if (rawUrl.startsWith("/")) return `https://www.todojuegos.cl${rawUrl}`;
  return rawUrl;
}

function stripTags(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normaliza la consulta para el buscador de TodoJuegos:
 * elimina tildes/diacríticos y remueve el sufijo de plataforma (PS5/PS4).
 */
export function buildTodoJuegosQuery(query, game) {
  const base = query || game?.name || "";
  return base
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(PS5|PS4)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parsea el HTML devuelto por buscador_ajax.asp y extrae productos con precio.
 */
export function parseTodoJuegosHtml(html, platform = null) {
  if (!html || !html.trim()) return [];

  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  const platformPattern = platform
    ? PLATFORM_PATTERNS[platform.toUpperCase()] || null
    : null;

  const results = [];
  let rowMatch;

  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    if (rowHtml.includes('colspan="3"')) continue;

    const cells = [];
    let cellMatch;
    cellRegex.lastIndex = 0;
    while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
      cells.push(cellMatch[1]);
    }

    if (cells.length < 3) continue;

    const [imgCell, infoCell, priceCell] = cells;

    const linkMatch = infoCell.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    const url = normalizeUrl(linkMatch[1]);
    const name = stripTags(linkMatch[2]);
    if (!name) continue;

    const categoryLine = stripTags(infoCell.split(/<br\s*\/?>/i)[0] || "");
    if (
      platformPattern &&
      !platformPattern.test(url || "") &&
      !platformPattern.test(categoryLine)
    ) {
      continue;
    }

    const imgMatch = imgCell.match(/<img\b[^>]*src=["']([^"']+)["']/i);
    const image = normalizeUrl(imgMatch?.[1] || null);

    const priceDigits = stripTags(priceCell).replace(/\D/g, "");
    const price = priceDigits ? parseInt(priceDigits, 10) : null;

    results.push({
      name,
      seller: "TodoJuegos",
      url,
      image,
      price: price && price > 0 ? price : null,
      currency: "CLP",
    });
  }

  return results;
}

/**
 * Busca un juego en TodoJuegos.cl y retorna resultados con precios.
 *
 * @param {string} query - Texto de búsqueda (ej: "Ghost of Yotei PS5")
 * @param {{name?: string, platform?: string}} [game] - Metadatos del juego
 * @returns {Promise<{store: string, query: string, results: Array, success: boolean}>}
 */
export async function searchTodoJuegos(query, game) {
  const searchQuery = buildTodoJuegosQuery(query, game);
  const platform = game?.platform || query.match(/\b(PS5|PS4)\b/i)?.[1] || null;

  try {
    console.log(`🔍 Buscando en TodoJuegos: "${searchQuery}"`);

    const url = `${TODOJUEGOS_SEARCH_URL}${encodeURIComponent(searchQuery)}&sp=${Date.now()}`;
    const response = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} en búsqueda TodoJuegos`);
    }

    const html = await response.text();
    const results = parseTodoJuegosHtml(html, platform);
    const withPrice = results.filter((r) => r.price !== null);

    console.log(
      `✅ TodoJuegos: ${results.length} productos, ${withPrice.length} con precio`
    );

    return {
      store: "todojuegos",
      query: searchQuery,
      results,
      scrapedAt: new Date().toISOString(),
      success: true,
    };
  } catch (error) {
    console.error("❌ Error buscando en TodoJuegos:", error.message);

    return {
      store: "todojuegos",
      query: searchQuery,
      results: [],
      error: error.message,
      scrapedAt: new Date().toISOString(),
      success: false,
    };
  }
}
