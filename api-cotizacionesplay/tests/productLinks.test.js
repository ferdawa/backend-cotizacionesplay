import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createSqliteStorage } from "../db/storage.js";
import { createPriceUpdater } from "../services/priceUpdater.js";
import { productUrl, readProduct, searchMercadoLibre } from "../scrapers/direct.js";

const game = { id: 1, name: "Minecraft", platform: "PS5" };
const url = "https://www.weplay.cl/minecraft.html";
const ml = "https://articulo.mercadolibre.cl/MLC-123-minecraft-_JM";
const html = '<script type="application/ld+json">{"@type":"Product","name":"Minecraft PS5","offers":{"price":25000,"priceCurrency":"CLP","availability":"InStock"}}</script>';

test("solo acepta fichas HTTPS de la tienda y elimina seguimiento", () => {
  assert.equal(productUrl("mercadolibre", ml + "?source=test#tracking"), ml);
  for (const bad of ["http://www.weplay.cl/a.html", url.replace(".cl", ".cl.evil.org"),
    "https://www.weplay.cl@localhost/a.html", "https://www.weplay.cl:3000/a.html", ml]) {
    assert.throws(() => productUrl("weplay", bad));
  }
});

test("administración autenticada, edición, prueba y borrado", async t => {
  const adminToken = "x".repeat(32);
  const app = createApp({ catalog: [game], adminToken });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  const path = base + "admin/games/1/links/weplay";
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + adminToken };
  const put = { method: "PUT", headers, body: JSON.stringify({ url }) };
  assert.equal((await fetch(path, { ...put, headers: {} })).status, 401);
  assert.equal((await fetch(path, { ...put, body: JSON.stringify({ url: ml }) })).status, 400);
  assert.equal((await fetch(path, put)).status, 204);
  const original = global.fetch;
  t.mock.method(global, "fetch", (u, opts) => u === url ? new Response(html) : original(u, opts));
  const result = await (await fetch(path + "/test", { ...put, method: "POST" })).json();
  assert.equal(result.item.price, 25000);
  const links = async () => (await fetch(base + "games/1/links")).json();
  assert.equal((await links())[0].last_price, 25000);
  assert.equal((await fetch(path, { method: "DELETE", headers })).status, 204);
  assert.deepEqual(await links(), []);
});

test("SQLite prioriza ficha, conserva precio anterior y vuelve al buscador sin stock", async t => {
  const storage = createSqliteStorage({ filePath: ":memory:" });
  t.after(() => storage.close());
  await storage.setLink(1, "weplay", url);
  let page = html, calls = 0;
  t.mock.method(global, "fetch", async (_, opts) => {
    assert.equal(opts.redirect, "manual");
    return page ? new Response(page) : new Response("", { status: 403 });
  });
  const updater = createPriceUpdater({ storage, catalog: [game], cooldownMs: 0,
    stores: [{ name: "weplay", async search() {
      calls++;
      return { success: true, results: [{ name: "Minecraft PS5", price: 28000 }] };
    }}] });
  assert.equal((await updater.updateGame(game)).results[0].bestPrice, 25000);
  assert.equal(calls, 0);
  page = html.replace("InStock", "OutOfStock");
  assert.equal((await updater.updateGame(game)).results[0].bestPrice, 28000);
  page = null;
  assert.equal((await updater.updateGame(game)).results[0].success, false);
  assert.deepEqual((await storage.getGameState(1)).prices, []);
  assert.equal(calls, 1);
  const [link] = await storage.getLinks(1);
  assert.equal(link.last_price, 25000);
  assert.equal(link.status, "HTTP 403");
});

test("Mercado Libre acepta metadatos CLP y resultados de búsqueda", async t => {
  let page = '<h1>Minecraft PS5</h1><meta property="product:price:amount" content="29.990"><meta property="product:price:currency" content="CLP">';
  t.mock.method(global, "fetch", async () => new Response(page));
  assert.equal((await readProduct("mercadolibre", ml, game)).price, 29990);
  page = '<div class="ui-search-layout__item"><a class="poly-component__title" href="' + ml + '">Minecraft PS5</a><div class="poly-price__current"><span class="andes-money-amount__fraction">29.990</span></div></div>';
  assert.equal((await searchMercadoLibre("Minecraft PS5")).results[0].price, 29990);
});
