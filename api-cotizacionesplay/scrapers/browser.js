import puppeteer from "puppeteer";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * Lanza Chromium headless, navega a `url`, valida que no haya error HTTP >= 400,
 * ejecuta `handler(page)` y cierra siempre el navegador.
 */
export async function withScrapedPage(url, handler) {
  let browser;

  try {
    browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-accelerated-2d-canvas",
        "--no-first-run",
        "--no-zygote",
        "--disable-gpu",
      ],
    });

    const page = await browser.newPage();
    await page.setUserAgent(DEFAULT_USER_AGENT);
    await page.setViewport({ width: 1920, height: 1080 });

    const response = await page.goto(url, {
      waitUntil: "networkidle2",
      timeout: 30000,
    });

    if (response && response.status() >= 400) {
      throw new Error(`HTTP ${response.status()} al consultar la tienda`);
    }

    return await handler(page);
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}
