import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import {
  buildTodoJuegosQuery,
  parseTodoJuegosHtml,
} from "../scrapers/todojuegos.js";
import { parseParisSearchHtml } from "../scrapers/paris.js";
import { parseShopifySuggestJson } from "../scrapers/shopify.js";
import { parseSniperSuggestJson } from "../scrapers/sniper.js";
import { searchAllStores } from "../services/priceUpdater.js";
import {
  buildSearchCandidates,
  detectItemCondition,
  filterRelevantResults,
  generateTitleVariants,
} from "../scrapers/queries.js";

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
    search: async (query, game) => ({
      store: "tienda-a",
      query,
      results: [
        { name: `${game.name} ${game.platform}`, price: 49990, currency: "CLP", url: "https://a.com/x", seller: "Vendedor A" },
        { name: `${game.name} Edición`, price: 59990, currency: "CLP", url: "https://a.com/x2", seller: "Vendedor A" },
      ],
      scrapedAt: new Date().toISOString(),
      success: true,
    }),
  },
  {
    name: "tienda-b",
    search: async (query, game) => ({
      store: "tienda-b",
      query,
      results: [
        { name: game.name, price: 44990, currency: "CLP", url: "https://b.com/x", seller: "Tienda B" },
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
    assert.equal(listBody.count,200);
    assert.equal(new Set(listBody.data.map(g=>g.name+g.platform)).size,200);
    assert.deepEqual(
      listBody.data.slice(13,23).map((game) => `${game.name} (${game.platform})`),
      [
        "Assassin's Creed Black Flag Resynced (PS5)",
        "Minecraft (PS5)",
        "Minecraft (PS4)",
        "The Last of Us Part II Remastered (PS5)",
        "Elden Ring (PS5)",
        "Stellar Blade (PS5)",
        "EA Sports FC 26 (PS5)",
        "Astro Bot (PS5)",
        "Metal Gear Solid Delta (PS5)",
        "Silent Hill f (PS5)",
      ]
    );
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

test("TodoJuegos normaliza consultas sin tildes ni plataforma y parsea HTML filtrando por plataforma", () => {
  assert.equal(
    buildTodoJuegosQuery("God of War Ragnarök PS5", {
      name: "God of War Ragnarök",
      platform: "PS5",
    }),
    "God of War Ragnarok"
  );
  assert.equal(buildTodoJuegosQuery("Ghost of Yotei PS5"), "Ghost of Yotei");

  const sampleHtml = `
    <table width="100%">
      <tr><td colspan="3"><hr></td></tr>
      <tr>
        <td><a href="//www.todojuegos.cl/Productos/PS5/Ghost-of-Yotei-Complete-Edition/"><img src="//www.todojuegos.cl/Productos/_mediaProd/34462/ghost.png" /></a></td>
        <td>Juegos&nbsp;PlayStation 5 <br><a href="//www.todojuegos.cl/Productos/PS5/Ghost-of-Yotei-Complete-Edition/"><span>Ghost Of Yotei</span> Complete Edition</a></td>
        <td><span>$ 72.000</span></td>
      </tr>
      <tr>
        <td><a href="//www.todojuegos.cl/Productos/PS4/Ghost-of-Tsushima/"><img src="//www.todojuegos.cl/Productos/_mediaProd/1/ps4.png" /></a></td>
        <td>Juegos&nbsp;PlayStation 4 <br><a href="//www.todojuegos.cl/Productos/PS4/Ghost-of-Tsushima/">Ghost Of Tsushima</a></td>
        <td><span>$ 29.000</span></td>
      </tr>
      <tr>
        <td><a href="//www.todojuegos.cl/Productos/PS5/[USADO]-Ghost-of-Yotei/"><img src="//www.todojuegos.cl/Productos/_mediaProd/33092/usado.png" /></a></td>
        <td>Juegos&nbsp;PlayStation 5 <br><a href="//www.todojuegos.cl/Productos/PS5/[USADO]-Ghost-of-Yotei/">[Usado] <span>Ghost Of Yotei</span></a></td>
        <td><span>$ 49.000</span></td>
      </tr>
    </table>
  `;

  const ps5Results = parseTodoJuegosHtml(sampleHtml, "PS5");
  assert.equal(ps5Results.length, 2);
  assert.equal(ps5Results[0].name, "Ghost Of Yotei Complete Edition");
  assert.equal(ps5Results[0].price, 72000);
  assert.equal(
    ps5Results[0].url,
    "https://www.todojuegos.cl/Productos/PS5/Ghost-of-Yotei-Complete-Edition/"
  );
  assert.equal(
    ps5Results[0].image,
    "https://www.todojuegos.cl/Productos/_mediaProd/34462/ghost.png"
  );
  assert.equal(ps5Results[1].name, "[Usado] Ghost Of Yotei");
  assert.equal(ps5Results[1].price, 49000);

  const allResults = parseTodoJuegosHtml(sampleHtml);
  assert.equal(allResults.length, 3);
});

test("buildSearchCandidates genera variantes deduplicadas desde nombre, aliases y reglas", () => {
  const candidates = buildSearchCandidates({
    name: "Alan Wake 2 Deluxe Edition",
    platform: "PS5",
    aliases: ["Alan Wake II", "alan wake 2 deluxe edition"],
  });

  assert.deepEqual(candidates, [
    "Alan Wake 2 Deluxe Edition PS5",
    "Alan Wake II PS5",
    "Alan Wake II Deluxe Edition PS5",
  ]);

  const spiderVariants = generateTitleVariants("Spider-Man 2");
  assert.ok(spiderVariants.includes("Spider-Man II"));
  assert.ok(spiderVariants.includes("SpiderMan 2"));
  assert.ok(spiderVariants.includes("Spider Man 2"));

  const gowVariants = generateTitleVariants("God of War Ragnarök");
  assert.ok(gowVariants.includes("God of War Ragnarok"));
});

test("POST /api/games/:id/update aplica fallback secuencial en aliases y corta en el primer acierto o error", async () => {
  const calls = { okStore: [], fallbackStore: [], failingStore: [] };
  const catalog = [
    {
      id: 20,
      name: "Alan Wake 2 Deluxe Edition",
      platform: "PS5",
      aliases: ["Alan Wake II"],
    },
  ];

  const stores = [
    {
      name: "tienda-directa",
      search: async (query) => {
        calls.okStore.push(query);
        return {
          store: "tienda-directa",
          query,
          results: [
            { name: "Alan Wake II Deluxe Edition PS5", price: 69990, url: "https://ok.cl/aw2" },
          ],
          success: true,
        };
      },
    },
    {
      name: "tienda-fallback",
      search: async (query) => {
        calls.fallbackStore.push(query);
        if (query === "Alan Wake II PS5") {
          return {
            store: "tienda-fallback",
            query,
            results: [{ name: "Alan Wake II Deluxe Edition", price: 43000, url: "https://fb.cl/aw2" }],
            success: true,
          };
        }
        return { store: "tienda-fallback", query, results: [], success: true };
      },
    },
    {
      name: "tienda-error",
      search: async (query) => {
        calls.failingStore.push(query);
        return {
          store: "tienda-error",
          query,
          results: [],
          error: "Timeout",
          success: false,
        };
      },
    },
  ];

  await withServer({ catalog, prices: new Map(), updates: new Map(), stores }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/games/20/update`, { method: "POST" });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.data.successfulCount, 2);
    assert.deepEqual(calls.okStore, ["Alan Wake 2 Deluxe Edition PS5"]);
    assert.deepEqual(calls.fallbackStore, [
      "Alan Wake 2 Deluxe Edition PS5",
      "Alan Wake II PS5",
    ]);
    assert.deepEqual(calls.failingStore, ["Alan Wake 2 Deluxe Edition PS5"]);

    const fbResult = body.data.results.find((r) => r.store === "tienda-fallback");
    assert.equal(fbResult.query, "Alan Wake II PS5");
    assert.equal(fbResult.bestPrice, 43000);
    assert.equal(fbResult.results[0].condition, "new");
    assert.equal(fbResult.results[0].conditionLabel, null);
  });
});

test("filterRelevantResults descarta relleno y ediciones distintas pero conserva usados", () => {
  const aw2 = { name: "Alan Wake 2 Deluxe Edition", platform: "PS5" };
  const aw2Filtered = filterRelevantResults(
    [
      { name: "Astro Royale 2", price: 10560 },
      { name: "Consola PS5 HW Digital GT7 A", price: 699990 },
      { name: "Alan Wake Remastered PS5", price: 24990 },
      { name: "Alan Wake II", price: 31000 },
      { name: "Alan Wake II Collector's Edition", price: 120000 },
      { name: "Alan Wake II Deluxe Edition", price: 43000 },
    ],
    aw2,
    "Alan Wake II PS5"
  );
  assert.deepEqual(
    aw2Filtered.map((r) => r.name),
    ["Alan Wake II Deluxe Edition"]
  );

  const ghost = { name: "Ghost of Yotei", platform: "PS5" };
  const ghostFiltered = filterRelevantResults(
    [
      { name: "Ghost of Tsushima Director's Cut PS5", price: 59990 },
      { name: "POP Games: Ghost of Yotei- Atsu", price: 16990 },
      { name: "PS5 GHOST OF YOTEI COMPLETE EDITION", price: 49990 },
      { name: "PS5 Ghost of Yotei", price: 69990 },
      { name: "[Usado] Ghost Of Yotei", price: 49000 },
    ],
    ghost,
    "Ghost of Yotei PS5"
  );
  assert.deepEqual(
    ghostFiltered.map((r) => r.name),
    ["PS5 Ghost of Yotei", "[Usado] Ghost Of Yotei"]
  );

  const deathStranding = { name: "Death Stranding", platform: "PS4" };
  const dsFiltered = filterRelevantResults(
    [
      { name: "Death Stranding Director's Cut", price: 39990 },
      { name: "Death Stranding PS4", price: 19990 },
    ],
    deathStranding,
    "Death Stranding PS4"
  );
  assert.deepEqual(
    dsFiltered.map((r) => r.name),
    ["Death Stranding PS4"]
  );

  const spider = { name: "Spider-Man 2", platform: "PS5" };
  const spiderFiltered = filterRelevantResults(
    [
      { name: "Spider-Man Miles Morales PS5", price: 17990 },
      { name: "Spider-Man 2 PS4", price: 29990 },
      { name: "Consola Switch 2 + Mario Kart World", price: 649990 },
      { name: "Juego Marvels SPIDERMAN 2 PS5 Std", price: 26990 },
    ],
    spider,
    "Spider-Man 2 PS5"
  );
  assert.deepEqual(
    spiderFiltered.map((r) => r.name),
    ["Juego Marvels SPIDERMAN 2 PS5 Std"]
  );

  const gow = { name: "God of War Ragnarök", platform: "PS5" };
  const gowFiltered = filterRelevantResults(
    [
      { name: "Control Inalámbrico DualSense PlayStation 5 GOD OF WAR RAGNAROK Reacondicionado", price: 116990 },
      { name: "God Of War Ragnarok Ps5", price: 26990 },
    ],
    gow,
    "God of War Ragnarök PS5"
  );
  assert.deepEqual(
    gowFiltered.map((r) => r.name),
    ["God Of War Ragnarok Ps5"]
  );
});

test("detectItemCondition identifica productos nuevos, usados y reacondicionados", () => {
  assert.deepEqual(detectItemCondition("PS5 Ghost of Yotei"), {
    condition: "new",
    conditionLabel: null,
  });
  assert.deepEqual(detectItemCondition("[Usado] Ghost Of Yotei"), {
    condition: "used",
    conditionLabel: "Usado",
  });
  assert.deepEqual(detectItemCondition("God of War PS5 Reacondicionado"), {
    condition: "refurbished",
    conditionLabel: "Reacondicionado",
  });
});

test("parseParisSearchHtml extrae productos y ofertas desde JSON-LD ignorando bloques inválidos", () => {
  const sampleHtml = `
    <html>
      <head>
        <script type="application/ld+json">{ invalid json </script>
        <script id="jsonld-webpage-plp" type="application/ld+json">
          {
            "@type": "WebPage",
            "mainEntity": {
              "@type": "ItemList",
              "itemListElement": [
                {
                  "@type": "ListItem",
                  "item": {
                    "name": "Juego PS5 Marvel's Spider-Man 2",
                    "url": "/juego-ps5-spider-man-2.html",
                    "image": ["https://img.paris.cl/sm2.jpg"],
                    "offers": {
                      "price": 26990,
                      "priceCurrency": "CLP"
                    }
                  }
                },
                {
                  "@type": "ListItem",
                  "item": {
                    "name": "God of War Ragnarok PS5",
                    "url": "https://www.paris.cl/gow.html",
                    "image": "//img.paris.cl/gow.jpg",
                    "offers": [
                      { "price": 54990, "priceCurrency": "CLP" },
                      { "price": 49990, "priceCurrency": "CLP" }
                    ]
                  }
                }
              ]
            }
          }
        </script>
      </head>
    </html>
  `;

  const parsed = parseParisSearchHtml(sampleHtml);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    name: "Juego PS5 Marvel's Spider-Man 2",
    seller: "Paris",
    url: "https://www.paris.cl/juego-ps5-spider-man-2.html",
    image: "https://img.paris.cl/sm2.jpg",
    price: 26990,
    currency: "CLP",
  });
  assert.equal(parsed[1].price, 49990);
  assert.equal(parsed[1].image, "https://img.paris.cl/gow.jpg");
});

test("parseSniperSuggestJson filtra agotados y normaliza precios y URLs", () => {
  const payload = {
    resources: {
      results: {
        products: [
          {
            title: "Spider-man 2 Playstation 5 - Snipercl",
            available: true,
            price: "64990",
            url: "/products/spider-man-2-ps5",
            image: "//sniper.cl/cdn/sm2.jpg",
          },
          {
            title: "Producto Agotado PS5",
            available: false,
            price: "39990",
            url: "/products/agotado",
          },
        ],
      },
    },
  };

  const parsed = parseSniperSuggestJson(payload);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], {
    name: "Spider-man 2 Playstation 5 - Snipercl",
    seller: "Sniper",
    url: "https://sniper.cl/products/spider-man-2-ps5",
    image: "https://sniper.cl/cdn/sm2.jpg",
    price: 64990,
    availability: "stock",
    currency: "CLP",
  });
});

test("parseShopifySuggestJson normaliza tiendas Shopify y deja en null precios 0", () => {
  const payload = {
    resources: {
      results: {
        products: [
          {
            title: "Silent Hill: Townfall PS5",
            available: true,
            price: "59990",
            url: "/products/silent-hill-townfall-ps5",
            image: "//cdn.shopify.com/sh.jpg",
          },
          {
            title: "Juego Ghost of Yotei Edición Completa Sony PS5",
            available: true,
            price: "0",
            url: "/products/yotei-completa",
          },
        ],
      },
    },
  };

  const parsed = parseShopifySuggestJson(payload, {
    baseUrl: "https://www.8-bits.cl",
    seller: "8-Bits",
  });
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    name: "Silent Hill: Townfall PS5",
    seller: "8-Bits",
    url: "https://www.8-bits.cl/products/silent-hill-townfall-ps5",
    image: "https://cdn.shopify.com/sh.jpg",
    price: 59990,
    availability: "stock",
    currency: "CLP",
  });
  assert.equal(parsed[1].price, null);
});

test("filterRelevantResults separa Ghost of Yotei base de Edición Completa", () => {
  const baseGame = { name: "Ghost of Yotei", platform: "PS5" };
  const baseFiltered = filterRelevantResults(
    [
      { name: "Juego PS5 Ghost of Yotei Edición Completa", price: 49990 },
      { name: "PS5 Ghost of Yotei", price: 69990 },
    ],
    baseGame,
    "Ghost of Yotei PS5"
  );
  assert.deepEqual(
    baseFiltered.map((r) => r.name),
    ["PS5 Ghost of Yotei"]
  );

  const completeGame = {
    name: "Ghost of Yotei Complete Edition",
    platform: "PS5",
    aliases: ["Ghost of Yotei Edición Completa"],
  };
  const completeFiltered = filterRelevantResults(
    [
      { name: "Juego PS5 Ghost of Yotei Edición Completa", price: 49990 },
      { name: "PS5 Ghost of Yotei", price: 69990 },
    ],
    completeGame,
    "Ghost of Yotei Edición Completa PS5"
  );
  assert.deepEqual(
    completeFiltered.map((r) => r.name),
    ["Juego PS5 Ghost of Yotei Edición Completa"]
  );
});

test("searchAllStores ejecuta tiendas con navegador después de las livianas y mantiene el orden", async () => {
  const events = [];
  const stores = [
    {
      name: "browser-1",
      usesBrowser: true,
      search: async () => {
        events.push("start:browser-1");
        await new Promise((r) => setTimeout(r, 10));
        events.push("end:browser-1");
        return {
          store: "browser-1",
          results: [{ name: "Juego Test PS5", price: 29000 }],
          success: true,
        };
      },
    },
    {
      name: "fetch-1",
      search: async () => {
        events.push("start:fetch-1");
        await new Promise((r) => setTimeout(r, 15));
        events.push("end:fetch-1");
        return {
          store: "fetch-1",
          results: [{ name: "Juego Test PS5", price: 39000 }],
          success: true,
        };
      },
    },
    {
      name: "fetch-2",
      search: async () => {
        events.push("start:fetch-2");
        await new Promise((r) => setTimeout(r, 5));
        events.push("end:fetch-2");
        return {
          store: "fetch-2",
          results: [{ name: "Juego Test PS5", price: 49000 }],
          success: true,
        };
      },
    },
  ];

  const results = await searchAllStores(
    { id: 99, name: "Juego Test", platform: "PS5" },
    stores
  );

  assert.deepEqual(
    results.map((r) => r.store),
    ["browser-1", "fetch-1", "fetch-2"]
  );
  assert.ok(events.indexOf("end:fetch-1") < events.indexOf("start:browser-1"));
  assert.ok(events.indexOf("end:fetch-2") < events.indexOf("start:browser-1"));
});

test("filterRelevantResults descarta PS3 para juegos PS4 y PS5", () => {
  const minecraftPs4 = { name: "Minecraft", platform: "PS4" };
  const filtered = filterRelevantResults(
    [
      { name: "Minecraft PS3", price: 19990 },
      { name: "Minecraft PlayStation 4", price: 24990 },
      { name: "Minecraft PS5", price: 32990 },
    ],
    minecraftPs4,
    "Minecraft PS4"
  );
  assert.deepEqual(
    filtered.map((r) => r.name),
    ["Minecraft PlayStation 4"]
  );
});
