import test from "node:test";
import assert from "node:assert/strict";
import { createPriceUpdater } from "../services/priceUpdater.js";
import { searchWeplay } from "../scrapers/weplay.js";

test("serializa juegos y tiendas, comparte duplicados y continúa tras un error", async () => {
  const calls = [];
  let active = 0, peak = 0;
  const updater = createPriceUpdater({
    catalog: [], cooldownMs: 0,
    storage: {
      async getGameState() { return {}; },
      async saveGamePrices(id) { if (id === 1) throw new Error("storage"); },
    },
    stores: ["a", "b"].map(name => ({
      name,
      async search(query, game) {
        calls.push(game.id);
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return { store: name, success: true, results: [{ name: game.name + " PS5", price: 30000 }] };
      },
    })),
  });
  const outcomes = await Promise.allSettled([1, 1, 2].map(id =>
    updater.updateGame({ id, name: id === 1 ? "Minecraft" : "Helldivers 2", platform: "PS5" })
  ));
  assert.deepEqual(calls, [1, 1, 2, 2]);
  assert.equal(peak, 1);
  assert.deepEqual(outcomes.map(r => r.status), ["rejected", "rejected", "fulfilled"]);
  assert.equal(outcomes[0].reason.message, "storage");
});

test("WePlay maneja 403 y luego lee precios HTML sin navegador", async t => {
  const html = '<div class="products-grid"><div class="product-item"><a class="product-item-link" href="/game">Minecraft</a><span data-price-type="finalPrice" data-price-amount="29990"></span></div></div>';
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1
    ? new Response("", { status: 403 }) : new Response(html));
  assert.match((await searchWeplay("Minecraft")).error, /403/);
  const result = await searchWeplay("Minecraft");
  assert.equal(result.results[0].price, 29990);
  assert.equal(result.results[0].url, "https://www.weplay.cl/game");
});
