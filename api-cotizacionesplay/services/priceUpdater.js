import { physical, cleanPrices } from "./discovery.js";
import { withProductLinks } from "./productLinks.js";
import {
  buildSearchCandidates,
  detectItemCondition,
  filterRelevantResults,
} from "../scrapers/queries.js";

async function searchSingleStore(store, game, candidates) {
  const primaryQuery = candidates[0] || `${game.name} ${game.platform}`.trim();
  const triedQueries = [];

  try {
    if (store.manualOnly && !store.hasLink)
      return { store: store.name, success: true, results: [], error: "Requiere enlace manual" };
    for (const query of store.once ? [primaryQuery] : candidates) {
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

      const relevant = result.direct ? result.results : filterRelevantResults(
        result.results || [],
        game,
        query
      );
      const withPrice = relevant.filter((r) => physical(r) && r.price > 0);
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
              verifiedAt: Date.now(),
              ...(r.normalPrice > r.price && { normalPrice: r.normalPrice }),
              ...(r.cardPrice > 0 && { cardPrice: r.cardPrice }),
              ...(r.availability && { availability: r.availability }),
              format: r.format || (/\b(digital|descargable|código de descarga)\b/i.test(r.name) ? "digital" : "physical"),
              ...(r.originalUSD && { originalUSD: r.originalUSD, fx: r.fx }),
              ...(r.paymentMethod && { paymentMethod: r.paymentMethod }),
              ...(r.transferPrice && { transferPrice: r.transferPrice }),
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
}

async function mapWithConcurrency(items, concurrency, mapper) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await mapper(items[current], current);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

/**
 * Busca un juego en todas las tiendas probando candidatos en cascada
 * (nombre principal, aliases y variantes por reglas) hasta encontrar precios.
 * Limita la concurrencia de fetch y ejecuta tiendas con navegador por separado
 * para reducir picos de RAM.
 */
export async function searchAllStores(game, stores, { concurrency = 2 } = {}) {
  const candidates = buildSearchCandidates(game);
  const indexed = stores.map((store, index) => ({ store, index }));
  const lightStores = indexed.filter((item) => !item.store.usesBrowser);
  const browserStores = indexed.filter((item) => item.store.usesBrowser);

  const orderedResults = new Array(stores.length);

  const lightResults = await mapWithConcurrency(
    lightStores,
    concurrency,
    (item) => searchSingleStore(item.store, game, candidates)
  );
  lightStores.forEach((item, i) => {
    orderedResults[item.index] = lightResults[i];
  });

  // Ejecutar scrapers con navegador en serie y luego de los fetch livianos para bajar pico de memoria
  for (const item of browserStores) {
    orderedResults[item.index] = await searchSingleStore(
      item.store,
      game,
      candidates
    );
  }

  return orderedResults;
}

/**
 * Orquesta actualizaciones manuales y automáticas con bloqueo de concurrencia
 * y persistencia de snapshots + historial.
 */
export function createPriceUpdater({
  catalog,
  storage,
  stores,
  cooldownMs=300000,
  storeConcurrency = 1,
  betweenGamesDelayMs = 2000,
  autoUpdateOnStartup = false,
  autoUpdateIntervalMs = 0,
  priceTtlMs = 6 * 60 * 60 * 1000,
  startupDelayMs = 1500,
  discover,
}) {
  const inFlightGames = new Map();
  let queue = Promise.resolve();
  let activeGameId = null;
  let inFlightCatalog = null;
  let startupTimer = null;
  let intervalTimer = null;
  let schedulerRunning = false;

  const batchStatus = {
    lastBatchAt: null,
    lastBatchTrigger: null,
    lastBatchError: null,
    lastBatchSummary: null,
  };

  const visits=new Map();
  const attempts=new Map();
  let nextDiscovery=0;
  const limit=6;
  const health = new Map();
  const single = new Set();

  async function executeGameScrape(game, selected) {
    console.log(`\n🎮 Actualizando precios para: ${game.name}`);

    const sources = await withProductLinks(game, selected ? [selected] : stores, storage);
    const results = await searchAllStores(game, sources, { concurrency: storeConcurrency });
    const successful = results.filter((r) => r.success && r.results.length > 0);
    const now = Date.now();

    for (const r of results) {
      health.set(r.store, {
        store: r.store, checked: now, game: game.name,
        status: r.error === "Requiere enlace manual" ? "Enlace manual" : !r.success ? (/403|429|restri|cloudflare|verificaci/i.test(r.error) ? "Bloqueo" : "Error")
          : r.results.length ? "Con precios" : "Sin resultados",
        count: r.results.length,
      });
    }
    if (selected) {
      const state = await storage.getGameState(game.id);
      const rest = cleanPrices(state.prices).filter(p => p.store !== selected.name);
      await storage.saveGamePrices(game.id, [...rest, ...successful], state.lastUpdate ?? 0, successful, now);
    } else if (successful.length > 0 || sources.some(source => source.hasLink)) {
      await storage.saveGamePrices(game.id, successful, now);
    }

    console.log(
      `✅ Actualización completada: ${successful.length}/${results.length} tiendas con resultados\n`
    );

    return {
      cooldownActive: false,
      gameId: game.id,
      gameName: game.name,
      results,
      successfulCount: successful.length,
      totalCount: results.length,
      nextUpdateAvailable: new Date(now + cooldownMs).toISOString(),
    };
  }

  function updateStore(game, store) {
    if (single.has(game.id) || inFlightGames.has(game.id)) return null;
    single.add(game.id);
    const task = queue.then(async () => {
      activeGameId = game.id;
      try { return await executeGameScrape(game, store); }
      finally { activeGameId = null; single.delete(game.id); }
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
  }

  async function updateGame(game, { checkCooldown = true } = {}) {
    if (!inFlightGames.has(game.id) && (inFlightGames.size+single.size>=4 || process.memoryUsage.rss()>350*1048576)){
      return {cooldownActive:true,remainingMs:60000,nextUpdateAvailable:new Date(Date.now()+60000).toISOString()};
    }
    if (checkCooldown && !inFlightGames.has(game.id)) {
      const state = await storage.getGameState(game.id);
      const now = Date.now();
      if (state.lastUpdate && now - state.lastUpdate < cooldownMs) {
        const remainingMs = cooldownMs - (now - state.lastUpdate);
        return {
          cooldownActive: true,
          remainingMs,
          nextUpdateAvailable: new Date(
            state.lastUpdate + cooldownMs
          ).toISOString(),
        };
      }
    }

    if (inFlightGames.has(game.id)) {
      return inFlightGames.get(game.id);
    }

    // Both manual requests and scheduled batches share one worker per process.
    const promise = queue.then(async () => {
      activeGameId = game.id;
      try {
        return await executeGameScrape(game);
      } finally {
        activeGameId = null;
        inFlightGames.delete(game.id);
      }
    });
    // Discard the previous result and keep processing after a failed write.
    queue = promise.then(() => undefined, () => undefined);

    inFlightGames.set(game.id, promise);
    return promise;
  }

  async function updateCatalog({
    onlyStale = false,
    staleAfterMs = priceTtlMs,
    trigger = "manual",
  } = {}) {
    if (inFlightCatalog) {
      return { alreadyRunning: true, results: [] };
    }

    const runPromise = (async () => {
      console.log(
        `\n🔄 Iniciando actualización masiva (${trigger}${
          onlyStale ? ", solo desactualizados" : ""
        })...\n`
      );

      const allResults = [];
      let scrapedCount = 0;

      const now=Date.now();
      const states=await storage.getAllGameStates();
      const priority=game=>{
        const last=Math.max(states.get(game.id)?.lastUpdate||0,attempts.get(game.id)||0);
        const popular=visits.get(game.id);
        const weight=popular && now-popular.at<86400000 ? Math.min(3,popular.count) : 0;
        const age=now-Date.parse(game.releaseDate);
        const ttl=(game.preorder && !(age>0)) || Math.abs(age)<30*86400000 || weight>=2 ? staleAfterMs :
          age>365*86400000 ? staleAfterMs*3 : staleAfterMs*2;
        return {game,last,ttl,score:now-last+weight*staleAfterMs};
      };
      const pending=catalog.map(priority).sort((a,b)=>b.score-a.score);
      for (const {game,last,ttl} of pending) {
        if(scrapedCount>=limit || process.memoryUsage.rss()>350*1048576)break;
        if (onlyStale) {
          const state = states.get(game.id);
          if (last && Date.now()-last<ttl) {
            allResults.push({
              gameId: game.id,
              gameName: game.name,
              skipped: true,
              reason: "fresh",
              storesWithResults: state?.prices?.length||0,
              totalStores: stores.length,
            });
            continue;
          }
        }

        if (scrapedCount > 0 && betweenGamesDelayMs > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, betweenGamesDelayMs)
          );
        }

        if (!catalog.includes(game)) continue;
        console.log(`\n📦 Procesando: ${game.name}`);
        attempts.set(game.id,Date.now());
        const outcome = await updateGame(game, { checkCooldown: true });
        if(outcome.cooldownActive){
          allResults.push({gameId:game.id,skipped:true,reason:"cooldown"});
          continue;
        }
        scrapedCount += 1;

        allResults.push({
          gameId: game.id,
          gameName: game.name,
          skipped: false,
          storesWithResults: outcome.successfulCount,
          totalStores: outcome.totalCount,
        });
      }

      console.log("\n✅ Actualización masiva completada\n");

      batchStatus.lastBatchAt = new Date().toISOString();
      batchStatus.lastBatchTrigger = trigger;
      batchStatus.lastBatchError = null;
      batchStatus.lastBatchSummary = {
        totalGames: catalog.length,
        updatedGames: scrapedCount,
        deferredGames: catalog.length-allResults.length,
        skippedGames: allResults.filter((r) => r.skipped).length,
      };

      return { alreadyRunning: false, results: allResults };
    })();

    inFlightCatalog = runPromise;

    try {
      return await runPromise;
    } catch (error) {
      batchStatus.lastBatchAt = new Date().toISOString();
      batchStatus.lastBatchTrigger = trigger;
      batchStatus.lastBatchError = error.message;
      throw error;
    } finally {
      inFlightCatalog = null;
    }
  }

  async function runBackgroundRefresh(trigger) {
    try {
      if(discover && !activeGameId && Date.now()>=nextDiscovery && process.memoryUsage.rss()<300*1048576 && !inFlightCatalog){
        nextDiscovery=Date.now()+86400000;
        try {await discover();}catch(err){console.warn("Descubrimiento aplazado",err.message);}
      }
      await updateCatalog({
        onlyStale: true,
        staleAfterMs: priceTtlMs,
        trigger,
      });
    } catch (error) {
      console.error(
        `❌ Error en actualización automática (${trigger}):`,
        error.message
      );
    }
  }

  function startScheduler() {
    if (schedulerRunning) return;
    schedulerRunning = true;

    if (autoUpdateOnStartup) {
      startupTimer = setTimeout(() => {
        startupTimer = null;
        runBackgroundRefresh("startup");
      }, Math.max(0, startupDelayMs));
      startupTimer.unref?.();
    }

    if (autoUpdateIntervalMs > 0) {
      intervalTimer = setInterval(() => {
        runBackgroundRefresh("interval");
      }, autoUpdateIntervalMs);
      intervalTimer.unref?.();
    }
  }

  function stopScheduler() {
    schedulerRunning = false;
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  }

  return {
    visit(id){
      const old=visits.get(id), at=Date.now();
      if(!old || at-old.at>60000) visits.set(id,{at,count:old && at-old.at<86400000?old.count+1:1});
    },
    updateGame,
    updateStore,
    storeHealth: () => stores.map(s => health.get(s.name) || { store: s.name, status: "Pendiente" }),
    updateCatalog,
    startScheduler,
    stopScheduler,
    isUpdatingAll: () => Boolean(inFlightCatalog),
    getStatus: () => ({
      storageKind: storage.kind,
      activeGameId,
      queuedGameIds: [...new Set([...inFlightGames.keys(), ...single])].filter(id => id !== activeGameId),
      storeConcurrency,
      nodeRssMiB: Math.round(process.memoryUsage.rss() / 1048576),
      isUpdatingAll: Boolean(inFlightCatalog),
      inFlightGameIds: [...new Set([...inFlightGames.keys(), ...single])],
      scheduler: {
        running: schedulerRunning,
        autoUpdateOnStartup,
        autoUpdateIntervalMs,
        priceTtlMs,
      },
      ...batchStatus,
    }),
  };
}
