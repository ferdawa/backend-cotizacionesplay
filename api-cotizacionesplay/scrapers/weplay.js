import { parse } from "node-html-parser";

const WEPLAY_SEARCH_URL = "https://www.weplay.cl/catalogsearch/result/?q=";
const BLOCKED_RESOURCE_TYPES = new Set([
  "image",
  "media",
  "font",
  "stylesheet",
]);

const LOW_MEMORY_CHROMIUM_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-accelerated-2d-canvas",
  "--no-first-run",
  "--no-zygote",
  "--disable-gpu",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-default-apps",
  "--disable-sync",
  "--metrics-recording-only",
  "--mute-audio",
  "--no-default-browser-check",
  "--renderer-process-limit=1",
  "--js-flags=--max-old-space-size=128",
];

let browserQueue = Promise.resolve();

function withBrowserLock(fn) {
  const run = browserQueue.then(fn, fn);
  browserQueue = run.catch(() => {});
  return run;
}

export function parseWeplayHtml(html) {
  const root = parse(html);
  return root.querySelectorAll(".products-grid .product-item").map(item => {
    const link = item.querySelector(".product-item-link");
    const image = item.querySelector(".product-image-photo");
    const final = item.querySelector('[data-price-type="finalPrice"][data-price-amount]');
    const special = item.querySelector(".special-price [data-price-amount]");
    const amount = final || special || item.querySelector(
      '[data-price-type="basePrice"][data-price-amount], .price-wrapper[data-price-amount]'
    );
    const price = Number.parseInt(amount?.getAttribute("data-price-amount"), 10);
    const href = link?.getAttribute("href");
    return {
      name: link?.text.trim() || null,
      url: href ? new URL(href, WEPLAY_SEARCH_URL).href : null,
      image: image?.getAttribute("src") || image?.getAttribute("data-src") || null,
      price: price > 0 ? price : null,
      priceType: final ? "finalPrice" : special ? "specialPrice" : "regularPrice",
      currency: "CLP",
    };
  });
}

// Release the HTTP document before starting Chromium for a dynamic page.
async function readProducts(response) {
  const html = await response.text();
  if (/cf-chl-|<title>Just a moment/i.test(html)) {
    throw new Error("WePlay requiere verificación de Cloudflare");
  }
  const results = parseWeplayHtml(html);
  if (results.some(item => item.price && item.name)) return results;
  if (/No se han encontrado resultados|Your search returned no results/i.test(html)) return [];
  return null;
}

/**
 * Busca un juego en Weplay por nombre y retorna resultados con precios.
 *
 * @param {string} query - Nombre del juego (ej: "Ghost of Yotei")
 * @returns {Promise<{store: string, results: Array, success: boolean}>}
 */
export function searchWeplay(query) {
  return withBrowserLock(async () => {
    let browser;
    let page;

    try {
      console.log(`🔍 Buscando en Weplay: "${query}"`);

      const url = WEPLAY_SEARCH_URL + encodeURIComponent(query);
      const direct = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!direct.ok || direct.headers.get("cf-mitigated") === "challenge") {
        await direct.body?.cancel();
        throw new Error("WePlay HTTP " + direct.status + " — acceso restringido");
      }
      const products = await readProducts(direct);
      if (products !== null) {
        return { store: "weplay", query, results: products, scrapedAt: new Date().toISOString(), success: true };
      }

      const { default: puppeteer } = await import("puppeteer");
      browser = await puppeteer.launch({
        headless: true,
        executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
        args: LOW_MEMORY_CHROMIUM_ARGS,
      });

      page = (await browser.pages())[0] || await browser.newPage();
      await page.setViewport({ width: 1280, height: 720 });
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) {
          return req.abort();
        }
        return req.continue();
      });

      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });

      if (response && response.status() >= 400) {
        throw new Error(
          `HTTP ${response.status()} — posible bloqueo Cloudflare`
        );
      }

      // Esperar a que carguen los productos o el mensaje de "sin resultados"
      await page
        .waitForSelector(
          ".products-grid .product-item, .search.results .message",
          { timeout: 15000 }
        )
        .catch(() => {
          // Si no aparece ninguno, seguimos e intentamos extraer lo que haya
        });

      const results = parseWeplayHtml(await page.content());
      return {
        store: "weplay",
        query,
        results,
        scrapedAt: new Date().toISOString(),
        success: true,
      };
    } catch (error) {
      console.error("❌ Error buscando en Weplay:", error.message);

      return {
        store: "weplay",
        query,
        results: [],
        error: error.message,
        scrapedAt: new Date().toISOString(),
        success: false,
      };
    } finally {
      if (page) {
        await page.close().catch(() => {});
      }
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  });
}
