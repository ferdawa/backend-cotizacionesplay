/**
 * Weplay Chile — Buscador por nombre de producto.
 *
 * Usa puppeteer-extra con stealth plugin y configuración de baja memoria
 * para extraer resultados desde la página de búsqueda.
 */

import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";

puppeteer.use(StealthPlugin());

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

      browser = await puppeteer.launch({
        headless: true,
        executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
        args: LOW_MEMORY_CHROMIUM_ARGS,
      });

      page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 720 });
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) {
          return req.abort();
        }
        return req.continue();
      });

      const url = WEPLAY_SEARCH_URL + encodeURIComponent(query);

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

      const results = await page.evaluate(() => {
        const items = document.querySelectorAll(".products-grid .product-item");
        if (items.length === 0) return [];

        return Array.from(items).map((item) => {
          const nameEl = item.querySelector(".product-item-link");
          const name = nameEl ? nameEl.textContent.trim() : null;
          const itemUrl = nameEl ? nameEl.getAttribute("href") : null;

          const imgEl = item.querySelector(".product-image-photo");
          const image = imgEl
            ? imgEl.getAttribute("src") || imgEl.getAttribute("data-src")
            : null;

          let price = null;
          let priceType = "regular";

          const finalPriceEl = item.querySelector(
            '[data-price-type="finalPrice"][data-price-amount]'
          );
          const specialPriceEl = item.querySelector(
            ".special-price [data-price-amount]"
          );
          const regularPriceEl = item.querySelector(
            '[data-price-type="basePrice"][data-price-amount], .price-wrapper[data-price-amount]'
          );

          if (finalPriceEl) {
            price = parseInt(finalPriceEl.getAttribute("data-price-amount"), 10);
            priceType = "finalPrice";
          } else if (specialPriceEl) {
            price = parseInt(
              specialPriceEl.getAttribute("data-price-amount"),
              10
            );
            priceType = "specialPrice";
          } else if (regularPriceEl) {
            price = parseInt(
              regularPriceEl.getAttribute("data-price-amount"),
              10
            );
            priceType = "regularPrice";
          }

          return { name, url: itemUrl, image, price, priceType, currency: "CLP" };
        });
      });

      const withPrice = results.filter((r) => r.price !== null);
      console.log(
        `✅ Weplay: ${results.length} productos, ${withPrice.length} con precio`
      );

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
