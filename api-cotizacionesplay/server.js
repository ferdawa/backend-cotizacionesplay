import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import { games, pricesCache, lastUpdates } from "./db/games.js";
import { searchFalabella } from "./scrapers/falabella.js";
import { searchWeplay } from "./scrapers/weplay.js";
import { searchTodoJuegos } from "./scrapers/todojuegos.js";
import {
  buildSearchCandidates,
  detectItemCondition,
  filterRelevantResults,
} from "./scrapers/queries.js";

// ES Modules dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, ".env") });

const PORT = process.env.PORT || 3001;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutos

/**
 * Cada tienda define su función de búsqueda.
 * Recibe (query, game) y devuelve { store, results[], success }.
 */
const DEFAULT_STORES = [
  { name: "falabella", search: searchFalabella },
  { name: "weplay", search: searchWeplay },
  { name: "todojuegos", search: searchTodoJuegos },
];

/**
 * Busca un juego en todas las tiendas probando candidatos en cascada
 * (nombre principal, aliases y variantes por reglas) hasta encontrar precios.
 */
async function searchAllStores(game, stores) {
  const candidates = buildSearchCandidates(game);

  const promises = stores.map(async (store) => {
    const primaryQuery = candidates[0] || `${game.name} ${game.platform}`.trim();
    const triedQueries = [];

    try {
      for (const query of candidates) {
        triedQueries.push(query);
        const result = await store.search(query, game);

        if (!result.success) {
          return {
            store: store.name,
            success: false,
            error: result.error || "Error al consultar la tienda",
            query,
            triedQueries,
            results: [],
          };
        }

        const relevant = filterRelevantResults(
          result.results || [],
          game,
          query
        );
        const withPrice = relevant.filter((r) => r.price > 0);
        if (withPrice.length > 0) {
          withPrice.sort((a, b) => a.price - b.price);

          return {
            store: store.name,
            success: true,
            query,
            triedQueries,
            results: withPrice.map((r) => {
              const { condition, conditionLabel } = detectItemCondition(r.name);
              return {
                name: r.name,
                seller: r.seller || store.name,
                price: r.price,
                currency: r.currency || "CLP",
                url: r.url,
                image: r.image,
                condition,
                conditionLabel,
              };
            }),
            bestPrice: withPrice[0].price,
            scrapedAt: result.scrapedAt,
          };
        }
      }

      return {
        store: store.name,
        success: true,
        error: "Sin resultados con precio",
        query: primaryQuery,
        triedQueries,
        results: [],
      };
    } catch (error) {
      return {
        store: store.name,
        success: false,
        error: error.message,
        query: triedQueries.at(-1) || primaryQuery,
        triedQueries,
        results: [],
      };
    }
  });

  return Promise.all(promises);
}

/**
 * Construye la aplicación Express con dependencias inyectables para facilitar pruebas.
 */
export function createApp({
  catalog = games,
  prices = pricesCache,
  updates = lastUpdates,
  stores = DEFAULT_STORES,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  betweenGamesDelayMs = 2000,
} = {}) {
  const app = express();

  // Middleware
  app.use(cors());
  app.use(express.json());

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
      endpoints: {
        games: "/api/games",
        gameById: "/api/games/:id",
        updatePrices: "/api/games/:id/update",
        updateAll: "/api/update-all",
      },
    });
  });

  // Obtener todos los juegos
  app.get("/api/games", (req, res) => {
    try {
      const gamesWithPrices = catalog.map((game) => {
        const cachedPrices = prices.get(game.id) || [];
        const lastUpdate = updates.get(game.id);

        return {
          ...game,
          prices: cachedPrices,
          lastUpdate: lastUpdate ? new Date(lastUpdate).toISOString() : null,
        };
      });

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
  app.get("/api/games/:id", (req, res) => {
    try {
      const gameId = Number(req.params.id);
      const game = Number.isInteger(gameId)
        ? catalog.find((g) => g.id === gameId)
        : undefined;

      if (!game) {
        return res.status(404).json({
          success: false,
          error: "Juego no encontrado",
        });
      }

      const cachedPrices = prices.get(gameId) || [];
      const lastUpdate = updates.get(gameId);

      res.json({
        success: true,
        data: {
          ...game,
          prices: cachedPrices,
          lastUpdate: lastUpdate ? new Date(lastUpdate).toISOString() : null,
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
      const gameId = Number(req.params.id);
      const game = Number.isInteger(gameId)
        ? catalog.find((g) => g.id === gameId)
        : undefined;

      if (!game) {
        return res.status(404).json({
          success: false,
          error: "Juego no encontrado",
        });
      }

      // Verificar cooldown
      const lastUpdate = updates.get(gameId);
      const now = Date.now();

      if (lastUpdate && now - lastUpdate < cooldownMs) {
        const remainingMs = cooldownMs - (now - lastUpdate);
        const remainingMinutes = Math.ceil(remainingMs / 1000 / 60);

        return res.status(429).json({
          success: false,
          error: `Por favor espera ${remainingMinutes} minutos antes de actualizar nuevamente`,
          remainingMs,
          nextUpdateAvailable: new Date(lastUpdate + cooldownMs).toISOString(),
        });
      }

      console.log(`\n🎮 Actualizando precios para: ${game.name}`);

      const results = await searchAllStores(game, stores);
      const successful = results.filter((r) => r.success && r.results.length > 0);

      if (successful.length > 0) {
        prices.set(gameId, successful);
        updates.set(gameId, now);
      }

      console.log(
        `✅ Actualización completada: ${successful.length}/${results.length} tiendas con resultados\n`
      );

      res.json({
        success: true,
        data: {
          gameId,
          gameName: game.name,
          results,
          successfulCount: successful.length,
          totalCount: results.length,
          nextUpdateAvailable: new Date(now + cooldownMs).toISOString(),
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

  // Actualizar todos los juegos (para cron job)
  app.post("/api/update-all", async (req, res) => {
    try {
      console.log("\n🔄 Iniciando actualización masiva...\n");

      const allResults = [];

      for (let i = 0; i < catalog.length; i += 1) {
        const game = catalog[i];
        console.log(`\n📦 Procesando: ${game.name}`);

        const results = await searchAllStores(game, stores);
        const successful = results.filter(
          (r) => r.success && r.results.length > 0
        );

        if (successful.length > 0) {
          prices.set(game.id, successful);
          updates.set(game.id, Date.now());
        }

        allResults.push({
          gameId: game.id,
          gameName: game.name,
          storesWithResults: successful.length,
          totalStores: results.length,
        });

        // Delay entre juegos para no sobrecargar
        if (betweenGamesDelayMs > 0 && i < catalog.length - 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, betweenGamesDelayMs)
          );
        }
      }

      console.log("\n✅ Actualización masiva completada\n");

      res.json({
        success: true,
        message: "Actualización masiva completada",
        results: allResults,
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
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`\n🚀 Servidor corriendo en http://localhost:${PORT}`);
    console.log(`📝 Endpoints disponibles:`);
    console.log(`   GET  /api/games`);
    console.log(`   GET  /api/games/:id`);
    console.log(`   POST /api/games/:id/update`);
    console.log(`   POST /api/update-all\n`);
  });
}
