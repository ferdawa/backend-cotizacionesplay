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

test("catálogo protegido persiste cambios, evita duplicados y no reutiliza IDs", async t => {
  const storage = createSqliteStorage({ filePath: ":memory:" });
  t.after(() => storage.close());
  const token = "a".repeat(32);
  function start() {
    const server = createApp({ storage, catalog: [game], adminToken: token }).listen(0);
    t.after(() => server.close());
    return "http://127.0.0.1:" + server.address().port + "/api/";
  }
  const base = start();
  function change(method, id = "", body = {}) {
    return fetch(base + "admin/games" + id, { method, headers: {
      Authorization: "Bearer " + token, "Content-Type": "application/json"
    }, body: JSON.stringify(body) });
  }
  assert.equal((await fetch(base + "admin/games", { method: "POST" })).status, 401);
  assert.equal((await change("POST", "", game)).status, 409);
  assert.equal((await change("POST", "", { ...game, image: "javascript:x" })).status, 400);
  assert.equal((await change("POST", "", { ...game, edition: "Gold", releaseDate: "2027-02-29" })).status, 400);
  const created = await (await change("POST", "", { ...game, edition: "Gold", releaseDate: "2027-03-01", preorder: true })).json();
  assert.equal(created.releaseDate, "2027-03-01");
  assert.equal(created.preorder, true);
  assert.equal(created.id, 2);
  assert.equal(created.name, "Minecraft Gold");
  assert.equal((await change("PUT", "/2", { ...game, platform: "PS4", aliases: ["Mine"] })).status, 200);
  assert.equal((await change("DELETE", "/1")).status, 200);
  const list = await (await fetch(start() + "games")).json();
  assert.equal(list.data.length, 1);
  assert.deepEqual(list.data[0].aliases, ["Mine"]);
  assert.equal(list.data[0].platform, "PS4");
  assert.equal((await change("DELETE", "/2")).status, 200);
  assert.equal((await (await change("POST", "", game)).json()).id, 3);
});

test("actualizar una tienda preserva las otras ofertas, historial y fecha global", async t => {
  const storage = createSqliteStorage({ filePath: ":memory:" });
  t.after(() => storage.close());
  const calls = [];
  const stores = ["weplay", "paris"].map(name => ({ name, async search() {
    calls.push(name);
    return { success: true, results: [{ name: "Minecraft PS5", price: calls.length * 10000 }] };
  }}));
  const app = createApp({ storage, catalog: [game], stores, adminToken: "a".repeat(32) });
  await app.locals.ready;
  await app.locals.updater.updateGame(game);
  const before = await storage.getGameState(1);
  const server = app.listen(0);
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/api/admin/";
  const path = base + "games/1/stores/paris/update";
  const headers = { Authorization: "Bearer " + "a".repeat(32) };
  assert.equal((await fetch(path, { method: "POST" })).status, 401);
  assert.equal((await (await fetch(path, { method: "POST", headers })).json()).price, 30000);
  assert.deepEqual(calls, ["weplay", "paris", "paris"]);
  const after = await storage.getGameState(1);
  assert.deepEqual(after.prices.map(p => p.bestPrice), [10000, 30000]);
  assert.equal(after.lastUpdate, before.lastUpdate);
  assert.equal((await storage.getPriceHistory(1)).history.length, 3);
  const health = await (await fetch(base + "health", { headers })).json();
  assert.equal(health.stores[1].status, "Con precios");
  assert.ok(health.nodeRssMiB > 0);
});
