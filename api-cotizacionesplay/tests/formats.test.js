import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "node-html-parser";
import { createSqliteStorage, createMemoryStorage } from "../db/storage.js";
import { productUrl } from "../scrapers/direct.js";
import { digitalOffer, officialPage } from "../scrapers/playstation.js";
import { parseABC, parseLider, retailStores } from "../scrapers/retail.js";
import { searchAllStores } from "../services/priceUpdater.js";

const game = { name: "Minecraft", platform: "PS5", id: 15 };
const product = { name: "Minecraft", offers: { price: 19.99, priceCurrency: "USD" } };

test("PS Store usa la edición y plataforma correctas y conserva el importe original sin tasa", () => {
  const url = officialPage(game);
  assert.notEqual(url, officialPage({ ...game, platform: "PS4" }));
  assert.equal(officialPage({ name: "Ghost of Yotei", platform: "PS5" }), null);
  assert.throws(() => productUrl("psstore", url.replace("es-cl", "en-us")));
  assert.throws(() => digitalOffer({ ...product, name: "Minecraft Upgrade" }, url, game, null));
  assert.equal(digitalOffer(product, url, game, null).price, null);
  assert.equal(digitalOffer(product, url, game, { rate: 1000 }).price, 19990);
});

test("el actualizador conserva formato y conversión, sin abrir un navegador", async t => {
  t.mock.method(global, "fetch", async url => url.includes("frankfurter")
    ? Response.json({ date: new Date().toISOString().slice(0, 10), base: "USD", quote: "CLP", rate: 1000 })
    : new Response('<script type="application/ld+json">' + JSON.stringify({ ...product, "@type": "Product" }) + '</script>'));
  const [ps] = await searchAllStores(game, [retailStores[0]]);
  assert.equal(ps.bestPrice, 19990);
  assert.equal(ps.results[0].originalUSD, 19.99);
  assert.equal(ps.results[0].format, "digital");
});

test("ABC prioriza precio web y Lider descarta agotados y enlaces externos", () => {
  const abc = parse('<div class="lp-product-tile"><a href="/juego/1.html" class="link">Juego PS5 Minecraft</a><div class="js-internet-price"><span class="price-value">$29.990</span></div></div>');
  assert.equal(parseABC(abc)[0].price, 29990);
  const item = { name: "Minecraft PS5", price: 33990, canonicalUrl: "/ip/game/12", availabilityStatusV2: { value: "IN_STOCK" } };
  const items = [item, { ...item, availabilityStatusV2: { value: "OUT_OF_STOCK" } }, { ...item, canonicalUrl: "https://example.com/a" }];
  const json = { props: { pageProps: { initialData: { searchResult: { itemStacks: [{ items }] } } } } };
  const result = parseLider(parse('<script id="__NEXT_DATA__">' + JSON.stringify(json) + '</script>'));
  assert.equal(result.length, 1);
  assert.equal(result[0].price, 33990);
});

for (const db of [createMemoryStorage(), createSqliteStorage({ filePath: ":memory:" })]) {
  test(db.kind + " separa historiales sin contaminar los mínimos físicos", async t => {
    t.after(() => db.close());
    await db.init();
    const prices = [{ store: "tienda", results: [
      { name: "Minecraft", price: 30000 },
      { name: "Minecraft digital", price: 20000, format: "digital" },
    ] }];
    await db.saveGamePrices(15, prices, Date.now() - 5000);
    await db.saveGamePrices(15, prices, Date.now());
    const states = await db.getAllGameStates();
    assert.equal(states.get(15).priceTrend.historicalLow, 30000);
    const physical = await db.getPriceHistory(15);
    assert.equal(physical.summary.currentBestPrice, 30000);
    const digital = await db.getPriceHistory(15, { format: "digital", store: "tienda", days: 30 });
    const daily = await db.getDailyPrices(15, 0);
    assert.equal(daily.find(row => row.format === "digital").bestPrice, 20000);
    assert.equal(daily.find(row => row.format === "physical").bestPrice, 30000);
    assert.deepEqual(await db.getDailyPrices(15, Date.now() + 5000), []);
    assert.equal(digital.history.length, 2);
    assert.equal(digital.summary.currentBestPrice, 20000);
    assert.equal(digital.history[0].format, "digital");
  });
}
