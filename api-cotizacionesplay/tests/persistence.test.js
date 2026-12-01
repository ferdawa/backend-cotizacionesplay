import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { createApp } from "../server.js";
import {
  createPostgresStorage,
  createSqliteStorage,
  resolvePostgresSsl,
} from "../db/storage.js";

async function withServer(options, fn) {
  const app = createApp({ betweenGamesDelayMs: 0, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await fn(baseUrl, app);
  } finally {
    app.locals.updater.stopScheduler();
    await new Promise((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function makeTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cotizaciones-test-"));
  return {
    dir,
    filePath: path.join(dir, "test.sqlite"),
  };
}

test("SQLite persiste precios, cooldown e historial entre reinicios del servidor", async () => {
  const { dir, filePath } = makeTempDbPath();
  const catalog = [{ id: 10, name: "Ghost of Yotei", platform: "PS5" }];
  const stores = [
    {
      name: "falabella",
      search: async () => ({
        store: "falabella",
        results: [
          {
            name: "PS5 Ghost of Yotei",
            price: 69990,
            currency: "CLP",
            url: "https://falabella.cl/yotei",
          },
        ],
        scrapedAt: new Date().toISOString(),
        success: true,
      }),
    },
  ];

  const storage1 = createSqliteStorage({ filePath });
  try {
    await withServer({ catalog, storage: storage1, stores }, async (baseUrl) => {
      const updateRes = await fetch(`${baseUrl}/api/games/10/update`, {
        method: "POST",
      });
      assert.equal(updateRes.status, 200);
      const updateBody = await updateRes.json();
      assert.equal(updateBody.data.successfulCount, 1);
    });
  } finally {
    await storage1.close();
  }

  // Simular reinicio abriendo una nueva instancia contra el mismo archivo SQLite
  const storage2 = createSqliteStorage({ filePath });
  try {
    await withServer({ catalog, storage: storage2, stores }, async (baseUrl) => {
      const listRes = await fetch(`${baseUrl}/api/games`);
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json();
      assert.equal(listBody.data[0].prices.length, 1);
      assert.equal(listBody.data[0].prices[0].bestPrice, 69990);
      assert.ok(listBody.data[0].lastUpdate);
      assert.ok(listBody.data[0].nextUpdateAvailable);

      // El cooldown también sobrevive al reinicio
      const cooldownRes = await fetch(`${baseUrl}/api/games/10/update`, {
        method: "POST",
      });
      assert.equal(cooldownRes.status, 429);

      // El historial también sobrevive al reinicio
      const historyRes = await fetch(`${baseUrl}/api/games/10/history`);
      assert.equal(historyRes.status, 200);
      const historyBody = await historyRes.json();
      assert.equal(historyBody.data.history.length, 1);
      assert.equal(historyBody.data.history[0].bestPrice, 69990);
      assert.equal(historyBody.data.history[0].store, "falabella");
      assert.equal(historyBody.data.summary.lowestEver.price, 69990);
    });
  } finally {
    await storage2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GET /api/games/:id/history registra variaciones, filtra por tienda/orden/límite y calcula resumen", async () => {
  const { dir, filePath } = makeTempDbPath();
  const storage = createSqliteStorage({ filePath });
  const catalog = [{ id: 1, name: "Ghost of Yotei", platform: "PS5" }];

  let round = 0;
  const stores = [
    {
      name: "todojuegos",
      search: async () => {
        round += 1;
        if (round === 1) {
          return {
            store: "todojuegos",
            results: [
              {
                name: "[Usado] Ghost Of Yotei",
                price: 49000,
                url: "https://tj.cl/usado",
              },
              {
                name: "Ghost Of Yotei PS5",
                price: 69000,
                url: "https://tj.cl/nuevo",
              },
            ],
            success: true,
          };
        }
        return {
          store: "todojuegos",
          results: [
            {
              name: "Ghost Of Yotei PS5",
              price: 59990,
              url: "https://tj.cl/nuevo",
            },
          ],
          success: true,
        };
      },
    },
    {
      name: "falabella",
      search: async () => ({
        store: "falabella",
        results: [
          {
            name: "PS5 Ghost of Yotei",
            price: 64990,
            url: "https://falabella.cl/yotei",
          },
        ],
        success: true,
      }),
    },
  ];

  try {
    await withServer(
      { catalog, storage, stores, cooldownMs: 0 },
      async (baseUrl) => {
        const res1 = await fetch(`${baseUrl}/api/games/1/update`, {
          method: "POST",
        });
        assert.equal(res1.status, 200);

        await new Promise((r) => setTimeout(r, 10));

        const res2 = await fetch(`${baseUrl}/api/games/1/update`, {
          method: "POST",
        });
        assert.equal(res2.status, 200);

        const allHistoryRes = await fetch(`${baseUrl}/api/games/1/history`);
        assert.equal(allHistoryRes.status, 200);
        const allHistory = await allHistoryRes.json();

        // 2 rondas x 2 tiendas = 4 puntos históricos
        assert.equal(allHistory.data.history.length, 4);
        assert.equal(allHistory.data.summary.entriesCount, 4);
        assert.equal(allHistory.data.summary.currentBestPrice, 59990);
        assert.equal(allHistory.data.summary.lowestEver.price, 49000);
        assert.equal(allHistory.data.summary.lowestEver.condition, "used");
        assert.equal(allHistory.data.summary.highestEver.price, 64990);
        assert.equal(allHistory.data.summary.lowestNewEver.price, 59990);
        assert.equal(allHistory.data.summary.lowestNewEver.store, "todojuegos");

        // Filtrado por tienda + orden descendente + limit=1
        const filteredRes = await fetch(
          `${baseUrl}/api/games/1/history?store=todojuegos&order=desc&limit=1`
        );
        assert.equal(filteredRes.status, 200);
        const filtered = await filteredRes.json();
        assert.equal(filtered.data.history.length, 1);
        assert.equal(filtered.data.history[0].store, "todojuegos");
        assert.equal(filtered.data.history[0].bestPrice, 59990);
        assert.equal(filtered.data.summary.entriesCount, 2);

        const notFound = await fetch(`${baseUrl}/api/games/9999/history`);
        assert.equal(notFound.status, 404);
      }
    );
  } finally {
    await storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Auto-actualización al arrancar solo consulta juegos faltantes o vencidos y reporta /api/status", async () => {
  const { dir, filePath } = makeTempDbPath();
  const storage = createSqliteStorage({ filePath });
  const catalog = [
    { id: 1, name: "Juego Fresco", platform: "PS5" },
    { id: 2, name: "Juego Pendiente", platform: "PS5" },
  ];

  const scrapedGameIds = [];
  const stores = [
    {
      name: "tienda-mock",
      search: async (query, game) => {
        scrapedGameIds.push(game.id);
        return {
          store: "tienda-mock",
          results: [{ name: game.name, price: 39990, url: "https://mock.cl/x" }],
          success: true,
        };
      },
    },
  ];

  try {
    await storage.init();
    // Pre-cargar Juego 1 con timestamp reciente
    await storage.saveGamePrices(
      1,
      [
        {
          store: "tienda-mock",
          success: true,
          bestPrice: 35000,
          results: [{ name: "Juego Fresco", price: 35000, condition: "new" }],
        },
      ],
      Date.now()
    );

    await withServer(
      {
        catalog,
        storage,
        stores,
        autoUpdateOnStartup: true,
        priceTtlMs: 60_000,
        startupDelayMs: 10,
      },
      async (baseUrl, app) => {
        app.locals.updater.startScheduler();

        // Esperar a que termine la tarea de arranque en segundo plano
        for (let i = 0; i < 30; i += 1) {
          const statusRes = await fetch(`${baseUrl}/api/status`);
          const statusBody = await statusRes.json();
          if (statusBody.data.lastBatchAt) break;
          await new Promise((r) => setTimeout(r, 20));
        }

        // Solo debió scrapear el Juego 2
        assert.deepEqual(scrapedGameIds, [2]);

        const gamesRes = await fetch(`${baseUrl}/api/games`);
        const gamesBody = await gamesRes.json();
        assert.equal(gamesBody.data[0].prices[0].bestPrice, 35000);
        assert.equal(gamesBody.data[1].prices[0].bestPrice, 39990);

        const statusRes = await fetch(`${baseUrl}/api/status`);
        const statusBody = await statusRes.json();
        assert.equal(statusBody.data.storageKind, "sqlite");
        assert.equal(statusBody.data.scheduler.running, true);
        assert.equal(statusBody.data.lastBatchSummary.updatedGames, 1);
        assert.equal(statusBody.data.lastBatchSummary.skippedGames, 1);
      }
    );
  } finally {
    await storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/update-all devuelve 409 si ya hay una actualización masiva en curso", async () => {
  const catalog = [{ id: 1, name: "Juego Lento", platform: "PS5" }];
  let releaseScrape;
  const scrapeGate = new Promise((resolve) => {
    releaseScrape = resolve;
  });

  const slowStores = [
    {
      name: "lenta",
      search: async () => {
        await scrapeGate;
        return {
          store: "lenta",
          results: [{ name: "Juego Lento", price: 29990, url: "https://lenta.cl" }],
          success: true,
        };
      },
    },
  ];

  await withServer({ catalog, stores: slowStores }, async (baseUrl) => {
    const firstReq = fetch(`${baseUrl}/api/update-all`, { method: "POST" });
    await new Promise((r) => setTimeout(r, 20));

    const conflictRes = await fetch(`${baseUrl}/api/update-all`, {
      method: "POST",
    });
    assert.equal(conflictRes.status, 409);

    releaseScrape();
    const firstRes = await firstReq;
    assert.equal(firstRes.status, 200);
  });
});

test("createPostgresStorage ejecuta esquema, transacciones e historial contra Pool compatible", async () => {
  const queries = [];
  const snapshots = new Map();
  const historyRows = [];
  let nextHistoryId = 1;

  const handleQuery = async (sql, params = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    queries.push({ sql: normalized, params });

    if (normalized.startsWith("INSERT INTO game_snapshots")) {
      const [gameId, pricesJson, updatedAt] = params;
      snapshots.set(gameId, {
        game_id: gameId,
        prices_json: JSON.parse(pricesJson),
        updated_at: updatedAt,
      });
      return { rows: [] };
    }

    if (normalized.startsWith("INSERT INTO price_history")) {
      const [
        gameId,
        store,
        bestPrice,
        bestNewPrice,
        currency,
        offersCount,
        bestOfferName,
        bestOfferUrl,
        condition,
        recordedAt,
      ] = params;
      historyRows.push({
        id: nextHistoryId++,
        game_id: gameId,
        store,
        best_price: bestPrice,
        best_new_price: bestNewPrice,
        currency,
        offers_count: offersCount,
        best_offer_name: bestOfferName,
        best_offer_url: bestOfferUrl,
        condition,
        recorded_at: recordedAt,
      });
      return { rows: [] };
    }

    if (normalized.startsWith("SELECT game_id, prices_json, updated_at FROM game_snapshots")) {
      return { rows: [...snapshots.values()] };
    }

    if (normalized.startsWith("SELECT prices_json, updated_at FROM game_snapshots")) {
      const row = snapshots.get(params[0]);
      return { rows: row ? [row] : [] };
    }

    if (normalized.startsWith("SELECT prices_json FROM game_snapshots")) {
      const row = snapshots.get(params[0]);
      return { rows: row ? [{ prices_json: row.prices_json }] : [] };
    }

    if (normalized.startsWith("SELECT * FROM price_history")) {
      return { rows: historyRows.filter((r) => r.game_id === params[0]) };
    }

    return { rows: [] };
  };

  const mockPool = {
    query: handleQuery,
    connect: async () => ({
      query: handleQuery,
      release: () => {},
    }),
    end: async () => {},
  };

  const storage = createPostgresStorage({ pool: mockPool });
  await storage.init();

  await storage.saveGamePrices(
    1,
    [
      {
        store: "falabella",
        bestPrice: 54990,
        results: [
          {
            name: "PS5 Juego",
            price: 54990,
            currency: "CLP",
            url: "https://falabella.cl/j",
            condition: "new",
          },
        ],
      },
    ],
    1700000000000
  );

  const states = await storage.getAllGameStates();
  assert.equal(states.get(1).lastUpdate, 1700000000000);
  assert.equal(states.get(1).prices[0].bestPrice, 54990);

  const { history, summary } = await storage.getPriceHistory(1);
  assert.equal(history.length, 1);
  assert.equal(history[0].bestPrice, 54990);
  assert.equal(summary.lowestEver.price, 54990);
  assert.ok(queries.some((q) => q.sql === "BEGIN"));
  assert.ok(queries.some((q) => q.sql === "COMMIT"));

  await storage.close();
});

test("resolvePostgresSsl detecta URLs internas de Render, locales y externas", () => {
  assert.equal(
    resolvePostgresSsl("postgresql://user:pass@dpg-123456-a/cotizaciones", undefined, ""),
    false
  );
  assert.equal(
    resolvePostgresSsl("postgresql://user:pass@localhost:5432/cotizaciones", undefined, ""),
    false
  );
  assert.deepEqual(
    resolvePostgresSsl(
      "postgresql://user:pass@dpg-123456-a.oregon-postgres.render.com/cotizaciones",
      undefined,
      ""
    ),
    { rejectUnauthorized: false }
  );
  assert.equal(
    resolvePostgresSsl(
      "postgresql://user:pass@db.example.com/cotizaciones?sslmode=disable",
      undefined,
      ""
    ),
    false
  );
  assert.deepEqual(
    resolvePostgresSsl(
      "postgresql://user:pass@dpg-123456-a/cotizaciones?sslmode=require",
      undefined,
      ""
    ),
    { rejectUnauthorized: false }
  );
});
