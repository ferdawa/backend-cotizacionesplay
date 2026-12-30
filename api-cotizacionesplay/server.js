import { installAccounts } from "./services/accounts.js";
import { gmailSender } from "./services/gmail.js";
import { createMailAlerts } from "./services/mail.js";
import physicalGames from "./db/physical.json" with { type: "json" };
import expansion from "./db/expansion.json" with { type: "json" };
import coverage from "./db/coverage.json" with { type: "json" };
import { searchHites } from "./scrapers/bulk.js";
import { refreshFeeds } from "./services/feeds.js";
import {cleanPrices,excluded} from "./services/discovery.js";
import { searchMathogames, searchYoshiGame, searchFixGames } from "./scrapers/specialty.js";
import { installLinks } from "./services/productLinks.js";
import { searchMercadoLibre } from "./scrapers/direct.js";
import { retailStores } from "./scrapers/retail.js";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import { games } from "./db/games.js";
import {
  createMemoryStorage,
  createStorageFromEnv,
} from "./db/storage.js";
import { createPriceUpdater } from "./services/priceUpdater.js";
import { searchFalabella } from "./scrapers/falabella.js";
import { searchParis } from "./scrapers/paris.js";
import { searchSniper } from "./scrapers/sniper.js";
import { search8Bits } from "./scrapers/8bits.js";
import { searchBestmart } from "./scrapers/bestmart.js";
import { searchWeplay } from "./scrapers/weplay.js";
import { searchTodoJuegos } from "./scrapers/todojuegos.js";

// ES Modules dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, ".env") });

const PORT = process.env.PORT || 3001;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutos
const DEFAULT_AUTO_UPDATE_INTERVAL_MINUTES = 360; // 6 horas
const DEFAULT_PRICE_TTL_MS = DEFAULT_AUTO_UPDATE_INTERVAL_MINUTES * 60 * 1000;

function parseBooleanEnv(value, fallback) {
  if (value === undefined || value === "") return fallback;
  return !["false", "0", "no", "off"].includes(String(value).toLowerCase());
}

/**
 * Cada tienda define su función de búsqueda.
 * Recibe (query, game) y devuelve { store, results[], success }.
 */
export const DEFAULT_STORES = [
  ...retailStores,
  { name:"hites", once:true, search:searchHites },
  { name: "mercadolibre", search: searchMercadoLibre },
  { name: "mathogames", search: searchMathogames },
  { name: "yoshigame", search: searchYoshiGame },
  { name: "fixgames", search: searchFixGames },
  { name: "falabella", search: searchFalabella },
  { name: "paris", search: searchParis },
  { name: "sniper", search: searchSniper },
  { name: "8bits", search: search8Bits },
  { name: "bestmart", search: searchBestmart },
  { name: "todojuegos", search: searchTodoJuegos },
  ...(parseBooleanEnv(process.env.ENABLE_WEPLAY, true)
    ? [{ name: "weplay", search: searchWeplay, usesBrowser: true }]
    : []),
];

function parseNumberEnv(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function serializeGameWithState(game, state, cooldownMs, now = Date.now()) {
  const cachedPrices = cleanPrices(state?.prices || []);
  const lastUpdate = state?.lastUpdate ?? null;
  const nextUpdateAvailable =
    lastUpdate && lastUpdate + cooldownMs > now
      ? new Date(lastUpdate + cooldownMs).toISOString()
      : null;

  return {
    ...game,
    initial:undefined,initialOffers:undefined,
    prices: cachedPrices,
    ...(state?.priceTrend && { priceTrend: state.priceTrend }),
    lastUpdate: lastUpdate ? new Date(lastUpdate).toISOString() : null,
    nextUpdateAvailable,
  };
}

function findGameByParam(catalog, rawId) {
  const gameId = Number(rawId);
  if (!Number.isInteger(gameId)) return { gameId: null, game: undefined };
  return {
    gameId,
    game: catalog.find((g) => g.id === gameId),
  };
}

/**
 * Construye la aplicación Express con dependencias inyectables para facilitar pruebas.
 */
export function createApp({
  catalog: seed = [...games,...physicalGames,...expansion],
  prices,
  updates,
  storage,
  stores = DEFAULT_STORES,
  adminToken = process.env.ADMIN_TOKEN,
  accounts = {},
  storeConcurrency = 1,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  betweenGamesDelayMs = 2000,
  autoUpdateOnStartup = false,
  autoUpdateIntervalMs = 0,
  priceTtlMs = DEFAULT_PRICE_TTL_MS,
  startupDelayMs = 1500,
} = {}) {
  const app = express();
  const resolvedStorage =
    storage ||
    createMemoryStorage({
      prices: prices || new Map(),
      updates: updates || new Map(),
    });
  const catalog = [...seed];
  const ids = new Set(seed.map(g => g.id));
  const gmail=gmailSender(resolvedStorage,accounts.gmail);
  const readyPromise = Promise.resolve(resolvedStorage.init()).then(async () => {
    await gmail.load();
    const merged = new Map(seed.map(g => [g.id, g]));
    for (const game of await resolvedStorage.catalogChanges?.() || []) {
      ids.add(game.id);
      if (game.deleted) merged.delete(game.id);
      else merged.set(game.id, { ...merged.get(game.id), ...game,initial:undefined,initialOffers:undefined });
    }
    const active=[...merged.values()].filter(g=>!excluded.test(g.name));
    catalog.splice(0,catalog.length,...active);
    if(!seed.some(g=>g.initial || g.initialOffers))return;
    const migrated=(await resolvedStorage.reviewItems?.())?.has("physical-200");
    if(migrated)return;
    const existing=await resolvedStorage.getAllGameStates();
    const links=await resolvedStorage.linkedStores?.()||new Set();
    // Seed in small sequential batches, without starting a store search or replacing manual edits.
    for(let offset=0;offset<catalog.length;offset+=25){
      for(const game of catalog.slice(offset,offset+25)){
        const state=existing.get(game.id)||{};
        const extra=coverage.find(x=>x.id===game.id && x.name===game.name && x.platform===game.platform);
        const first=!state.lastUpdate && !state.prices?.length;
        const initial=first ? game.initialOffers || (game.initial?[game.initial]:[]) : [];
        const old=cleanPrices(state.prices);
        const offers=cleanPrices([...initial,...(extra?.offers||[])]).filter(p=>
          !old.some(o=>o.store===p.store) && (!state.lastUpdate || p.results[0].verifiedAt>state.lastUpdate));
        if(!offers.length)continue;
        const changed=offers.filter(p=>!links.has(game.id+":"+p.store));
        if(!changed.length)continue;
        const time=Math.max(...changed.map(p=>p.results[0].verifiedAt||game.firstSeen));
        await resolvedStorage.saveGamePrices(game.id,[...old,...changed],state.lastUpdate||time,changed,time);
      }
      await new Promise(resolve=>setImmediate(resolve));
    }
    await resolvedStorage.saveReview?.("physical-200",{done:true});
  });
  app.locals.ready = readyPromise;

  const send=accounts.send===undefined?gmail.send:accounts.send;
  const alerts=createMailAlerts(resolvedStorage,catalog,send);
  app.locals.alerts=alerts;
  const updater = createPriceUpdater({
    onPrices: alerts.schedule,
    catalog,
    storage: resolvedStorage,
    discover:stores===DEFAULT_STORES && seed.includes(expansion[0]) ? options=>refreshFeeds(catalog,resolvedStorage,options) : null,
    stores,
    storeConcurrency,
    cooldownMs,
    betweenGamesDelayMs,
    autoUpdateOnStartup,
    autoUpdateIntervalMs,
    priceTtlMs,
    startupDelayMs,
  });

  app.locals.storage = resolvedStorage;
  app.locals.updater = updater;

  // Middleware
  app.use("/api/account",express.json({limit:"16kb"}));
  app.use(express.json());
  app.use("/api", async (req, res, next) => { await readyPromise; next(); });
  installAccounts(app,{...accounts,send,alerts,storage:resolvedStorage,catalog});
  app.use(cors());
  installLinks(app, resolvedStorage, catalog, adminToken, { updater, ids, stores, gmail });

  // Servir archivos estáticos
  app.use("/static", express.static(path.join(__dirname, "public", "static")));

  // Logging middleware
  app.use((req, res, next) => {
    console.log(`${req.method} ${req.path}`);
    next();
  });

  // ==================== RUTAS ====================

  // Health check
  app.get("/", (req, res) => {
    res.json({
      status: "online",
      message: "API Cotizaciones Play",
      storage: resolvedStorage.kind,
      endpoints: {
        games: "/api/games",
        gameById: "/api/games/:id",
        gameHistory: "/api/games/:id/history",
        updatePrices: "/api/games/:id/update",
        updateAll: "/api/update-all",
        status: "/api/status",
      },
    });
  });

  // Estado del almacenamiento y scheduler
  app.get("/api/status", async (req, res) => {
    try {
      await readyPromise;
      res.json({
        success: true,
        data: updater.getStatus(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Obtener todos los juegos
  app.get("/api/games", async (req, res) => {
    try {
      await readyPromise;
      const states = await resolvedStorage.getAllGameStates();
      const now = Date.now();
      const gamesWithPrices = catalog.map((game) =>
        ({...serializeGameWithState(game, states.get(game.id), cooldownMs, now),views:updater.views(game.id)})
      );

      res.json({
        success: true,
        count: gamesWithPrices.length,
        data: gamesWithPrices,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Obtener un juego específico
  app.get("/api/games/:id", async (req, res) => {
    try {
      await readyPromise;
      const { gameId, game } = findGameByParam(catalog, req.params.id);

      if (!game) {
        return res.status(404).json({
          success: false,
          error: "Juego no encontrado",
        });
      }

      const state = await resolvedStorage.getGameState(gameId);

      res.json({
        success: true,
        data: serializeGameWithState(game, state, cooldownMs),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Obtener historial de precios de un juego
  app.get("/api/games/:id/history", async (req, res) => {
    try {
      await readyPromise;
      const { gameId, game } = findGameByParam(catalog, req.params.id);

      if (!game) {
        return res.status(404).json({
          success: false,
          error: "Juego no encontrado",
        });
      }

      updater.visit(gameId);
      if (req.query.series === "daily") {
        const days = Number(req.query.days);
        const since = [7, 30, 90, 365].includes(days) ? Date.now() - days * 86400000 : 0;
        const history = await resolvedStorage.getDailyPrices(gameId, since);
        return res.json({ success: true, data: { gameId, history:history.filter(row=>row.format!=="digital") } });
      }
      const { history, summary } = await resolvedStorage.getPriceHistory(
        gameId,
        {...req.query,format:"physical"}
      );

      res.json({
        success: true,
        data: {
          gameId,
          gameName: game.name,
          platform: game.platform,
          summary,
          history,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Actualizar precios de un juego
  app.post("/api/games/:id/update", async (req, res) => {
    try {
      await readyPromise;
      const { game } = findGameByParam(catalog, req.params.id);

      if (!game) {
        return res.status(404).json({
          success: false,
          error: "Juego no encontrado",
        });
      }

      const outcome = await updater.updateGame(game, { checkCooldown: true });

      if (outcome.cooldownActive) {
        const remainingMinutes = Math.ceil(outcome.remainingMs / 1000 / 60);
        return res.status(429).json({
          success: false,
          error: `Por favor espera ${remainingMinutes} minutos antes de actualizar nuevamente`,
          remainingMs: outcome.remainingMs,
          nextUpdateAvailable: outcome.nextUpdateAvailable,
        });
      }

      res.json({
        success: true,
        data: {
          gameId: outcome.gameId,
          gameName: outcome.gameName,
          results: outcome.results,
          successfulCount: outcome.successfulCount,
          totalCount: outcome.totalCount,
          nextUpdateAvailable: outcome.nextUpdateAvailable,
        },
      });
    } catch (error) {
      console.error("❌ Error en actualización:", error);
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Actualizar todos los juegos (manual o para cron job)
  app.post("/api/update-all", async (req, res) => {
    try {
      await readyPromise;
      const onlyStale = catalog.length>6 || req.query.onlyStale === "true";
      const outcome = await updater.updateCatalog({
        onlyStale,
        staleAfterMs: priceTtlMs,
        trigger: "api",
      });

      if (outcome.alreadyRunning) {
        return res.status(409).json({
          success: false,
          error: "Ya hay una actualización masiva en curso",
        });
      }

      res.json({
        success: true,
        message: "Actualización masiva completada",
        results: outcome.results,
      });
    } catch (error) {
      console.error("❌ Error en actualización masiva:", error);
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Middleware de manejo de errores
  app.use((err, req, res, next) => {
    console.error("❌ Error no manejado:", err.stack);
    res.status(500).json({
      success: false,
      error:
        process.env.NODE_ENV === "production"
          ? "Error interno del servidor"
          : err.message,
    });
  });

  // Manejo de rutas no encontradas
  app.use((req, res) => {
    res.status(404).json({
      success: false,
      error: "Ruta no encontrada",
    });
  });

  return app;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isEntrypoint) {
  const storage = createStorageFromEnv();
  const autoUpdateOnStartup = parseBooleanEnv(
    process.env.AUTO_UPDATE_ON_STARTUP,
    true
  );
  const autoUpdateIntervalMinutes = parseNumberEnv(
    process.env.AUTO_UPDATE_INTERVAL_MINUTES,
    DEFAULT_AUTO_UPDATE_INTERVAL_MINUTES
  );
  const priceTtlMinutes = parseNumberEnv(
    process.env.PRICE_TTL_MINUTES,
    autoUpdateIntervalMinutes > 0
      ? autoUpdateIntervalMinutes
      : DEFAULT_AUTO_UPDATE_INTERVAL_MINUTES
  );

  await storage.init();

  const app = createApp({
    storage,
    storeConcurrency: 1,
    autoUpdateOnStartup,
    autoUpdateIntervalMs: autoUpdateIntervalMinutes * 60 * 1000,
    priceTtlMs: priceTtlMinutes * 60 * 1000,
  });

  await app.locals.ready;
  const server = app.listen(PORT, () => {
    console.log(`\n🚀 Servidor corriendo en http://localhost:${PORT}`);
    console.log(`💾 Persistencia activa: ${storage.kind}`);
    console.log(
      `⏱️  Auto-actualización: startup=${autoUpdateOnStartup}, intervalo=${autoUpdateIntervalMinutes}m, TTL=${priceTtlMinutes}m`
    );
    console.log(`📝 Endpoints disponibles:`);
    console.log(`   GET  /api/games`);
    console.log(`   GET  /api/games/:id`);
    console.log(`   GET  /api/games/:id/history`);
    console.log(`   GET  /api/status`);
    console.log(`   POST /api/games/:id/update`);
    console.log(`   POST /api/update-all\n`);

    app.locals.updater.startScheduler();
  });

  const shutdown = async (signal) => {
    console.log(`\n🛑 Recibido ${signal}, cerrando servidor...`);
    app.locals.updater.stopScheduler();
    await new Promise((resolve) => server.close(resolve));
    await storage.close();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
