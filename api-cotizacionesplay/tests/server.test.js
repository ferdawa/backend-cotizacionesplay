import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";

async function withServer(options, fn) {
  const app = createApp({ betweenGamesDelayMs: 0, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

// Mock stores para tests (sin red real)
const mockStores = [
  {
    name: "tienda-a",
    search: async (query) => ({
      store: "tienda-a",
      query,
      results: [
        { name: "Juego X PS5", price: 49990, currency: "CLP", url: "https://a.com/x", seller: "Vendedor A" },
        { name: "Juego X Edición", price: 59990, currency: "CLP", url: "https://a.com/x2", seller: "Vendedor A" },
      ],
      scrapedAt: new Date().toISOString(),
      success: true,
    }),
  },
  {
    name: "tienda-b",
    search: async (query) => ({
      store: "tienda-b",
      query,
      results: [
        { name: "Juego X", price: 44990, currency: "CLP", url: "https://b.com/x", seller: "Tienda B" },
      ],
      scrapedAt: new Date().toISOString(),
      success: true,
    }),
  },
  {
    name: "tienda-fallida",
    search: async () => ({
      store: "tienda-fallida",
      results: [],
      error: "Cloudflare bloqueó",
      success: false,
    }),
  },
];

test("GET / responde estado online y lista de endpoints", async () => {
  await withServer({ stores: mockStores }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "online");
    assert.equal(body.endpoints.games, "/api/games");
  });
});

test("GET /api/games y GET /api/games/:id devuelven catálogo y 404 para IDs inválidos", async () => {
  const prices = new Map();
  const updates = new Map();

  await withServer({ prices, updates, stores: mockStores }, async (baseUrl) => {
    const listRes = await fetch(`${baseUrl}/api/games`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.success, true);
    assert.ok(listBody.count >= 1);
    assert.deepEqual(listBody.data[0].prices, []);
    assert.equal(listBody.data[0].lastUpdate, null);

    const singleRes = await fetch(`${baseUrl}/api/games/1`);
    assert.equal(singleRes.status, 200);
    const singleBody = await singleRes.json();
    assert.equal(singleBody.data.id, 1);

    for (const badId of ["9999", "1abc", "xyz"]) {
      const notFoundRes = await fetch(`${baseUrl}/api/games/${badId}`);
      assert.equal(notFoundRes.status, 404);
    }
  });
});

test("GET /static sirve las imágenes locales de portada", async () => {
  await withServer({ stores: mockStores }, async (baseUrl) => {
    const res = await fetch(
      `${baseUrl}/static/imagenes/PS5%20Ghost%20Of%20Yotei%20Cover.png`
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /^image\/png/);
  });
});

test("POST /api/games/:id/update busca en tiendas, cachea mejores precios y aplica cooldown", async () => {
  const catalog = [
    { id: 10, name: "Juego Prueba", platform: "PS5" },
  ];
  const prices = new Map();
  const updates = new Map();

  await withServer({ catalog, prices, updates, stores: mockStores }, async (baseUrl) => {
    const updateRes = await fetch(`${baseUrl}/api/games/10/update`, {
      method: "POST",
    });
    assert.equal(updateRes.status, 200);
    const body = await updateRes.json();
    assert.equal(body.success, true);
    // 2 tiendas con resultados, 1 fallida
    assert.equal(body.data.successfulCount, 2);
    assert.equal(body.data.totalCount, 3);

    // Tienda A devuelve 2 resultados ordenados por precio
    const tiendaA = body.data.results.find((r) => r.store === "tienda-a");
    assert.equal(tiendaA.results.length, 2);
    assert.equal(tiendaA.bestPrice, 49990);

    // Tienda B devuelve el más barato
    const tiendaB = body.data.results.find((r) => r.store === "tienda-b");
    assert.equal(tiendaB.bestPrice, 44990);

    // Tienda fallida reporta error
    const fallida = body.data.results.find((r) => r.store === "tienda-fallida");
    assert.equal(fallida.success, false);

    // Verificar cache
    const gameRes = await fetch(`${baseUrl}/api/games/10`);
    const gameBody = await gameRes.json();
    assert.equal(gameBody.data.prices.length, 2);
    assert.ok(gameBody.data.lastUpdate);

    // Cooldown 429
    const cooldownRes = await fetch(`${baseUrl}/api/games/10/update`, {
      method: "POST",
    });
    assert.equal(cooldownRes.status, 429);
  });
});

test("POST /api/update-all actualiza el catálogo y rutas inexistentes devuelven 404", async () => {
  const catalog = [
    { id: 1, name: "Juego 1", platform: "PS5" },
    { id: 2, name: "Juego 2", platform: "PS5" },
  ];
  const prices = new Map();
  const updates = new Map();

  await withServer({ catalog, prices, updates, stores: mockStores }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/update-all`, { method: "POST" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.results.length, 2);
    // Cada juego tiene 2 tiendas exitosas de 3
    assert.equal(body.results[0].storesWithResults, 2);
    assert.equal(body.results[0].totalStores, 3);

    const notFound = await fetch(`${baseUrl}/no-existe`);
    assert.equal(notFound.status, 404);
  });
});
