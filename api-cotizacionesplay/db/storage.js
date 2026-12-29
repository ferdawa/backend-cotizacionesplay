import { accountSchema } from "./accounts.js";
import { linkStorage, linkSchema } from "./links.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";

const { Pool } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_SQLITE_PATH = path.resolve(
  __dirname,
  "..",
  "data",
  "cotizaciones.sqlite"
);

const catalogHistorySql = `
  SELECT game_id, CASE WHEN recorded_at >= ? THEN recorded_at ELSE 0 END AS sample_time, MIN(best_new_price) AS price
  FROM price_history
  WHERE best_new_price > 0 AND format = 'physical'
  GROUP BY game_id, sample_time`;

const chileDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Santiago" });

function attachPriceTrends(states, rows) {
  const daily = new Map();
  for (const row of rows) {
    const state = states.get(Number(row.game_id));
    const time = Number(row.sample_time);
    const price = Number(row.price);
    if (!state || !(price > 0)) continue;
    const latest=Math.max(state.lastUpdate||0,...state.prices.flatMap(p=>p.results?.map(o=>Number(o.verifiedAt)||0)||[]));
    if(time>=latest)continue;

    if (!state.priceTrend) state.priceTrend = {};
    const trend = state.priceTrend;
    trend.historicalLow = Math.min(trend.historicalLow ?? price, price);
    if (!time) continue;
    if (!daily.has(state)) daily.set(state, new Map());
    const days = daily.get(state);
    const day = chileDay.format(time);
    days.set(day, Math.min(days.get(day) ?? price, price));
    state.priceTrend = {
      ...trend,
      minimum: Math.min(trend?.minimum ?? price, price),
      previous: !trend.recordedAt || time > trend.recordedAt ? price : trend.previous,
      recordedAt: Math.max(time, trend?.recordedAt ?? 0),
    };
  }
  for (const [state, days] of daily) {
    state.priceTrend.days = days.size;
    state.priceTrend.average = Math.round([...days.values()].reduce((sum, value) => sum + value, 0) / days.size);
  }
  return states;
}

function catalogCutoff() {
  return Date.now() - 30 * 86400000;
}

/**
 * Normaliza los registros de historial a partir de las tiendas con resultados.
 */
function splitFormats(stores) {
  return stores.flatMap(entry => {
    if (!entry.results?.length) return [{ ...entry, format: entry.format || "physical" }];
    return ["physical", "digital"].flatMap(format => {
      const results = entry.results.filter(r => (r.format || "physical") === format && r.price > 0);
      if (!results.length) return [];
      return [{ ...entry, format, results, bestPrice: Math.min(...results.map(r => r.price)) }];
    });
  });
}

export function extractHistoryRecords(gameId, successfulStores, recordedAtMs) {
  if (!Array.isArray(successfulStores) || successfulStores.length === 0) {
    return [];
  }

  return splitFormats(successfulStores)
    .map((storeEntry) => {
      const validResults = Array.isArray(storeEntry.results)
        ? storeEntry.results
            .filter((r) => typeof r?.price === "number" && r.price > 0)
            .sort((a, b) => a.price - b.price)
        : [];

      const bestOffer = validResults[0] || null;
      const bestPrice =
        typeof storeEntry.bestPrice === "number" && storeEntry.bestPrice > 0
          ? storeEntry.bestPrice
          : bestOffer?.price;

      if (!bestPrice || bestPrice <= 0) {
        return null;
      }

      const bestNewOffer =
        validResults.find((r) => (r.condition || "new") === "new") || null;

      return {
        gameId,
        store: storeEntry.store, format: storeEntry.format,
        bestPrice: Math.round(bestPrice),
        bestNewPrice: bestNewOffer ? Math.round(bestNewOffer.price) : null,
        currency: bestOffer?.currency || "CLP",
        offersCount: validResults.length || 1,
        bestOfferName: bestOffer?.name || null,
        bestOfferUrl: bestOffer?.url || null,
        condition: bestOffer?.condition || "new",
        recordedAt: recordedAtMs,
      };
    })
    .filter(Boolean);
}

/**
 * Normaliza parámetros de consulta del historial.
 */
export function normalizeHistoryQuery({
  store,
  days,
  limit,
  order,
} = {}) {
  const normalizedStore =
    typeof store === "string" && store.trim() ? store.trim().toLowerCase() : null;

  const parsedDays = Number(days);
  const sinceMs =
    Number.isFinite(parsedDays) && parsedDays > 0
      ? Date.now() - parsedDays * 24 * 60 * 60 * 1000
      : null;

  const parsedLimit = Number(limit);
  const normalizedLimit =
    Number.isInteger(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 1000)
      : 200;

  const normalizedOrder =
    typeof order === "string" && order.toLowerCase() === "desc" ? "desc" : "asc";

  return {
    store: normalizedStore,
    sinceMs,
    limit: normalizedLimit,
    order: normalizedOrder,
  };
}

function formatHistoryRow(row) {
  return {
    id: Number(row.id),
    gameId: Number(row.game_id ?? row.gameId),
    store: row.store, format: row.format || "physical",
    bestPrice: Number(row.best_price ?? row.bestPrice),
    bestNewPrice:
      row.best_new_price != null
        ? Number(row.best_new_price)
        : row.bestNewPrice ?? null,
    currency: row.currency || "CLP",
    offersCount: Number(row.offers_count ?? row.offersCount ?? 1),
    bestOfferName: row.best_offer_name ?? row.bestOfferName ?? null,
    bestOfferUrl: row.best_offer_url ?? row.bestOfferUrl ?? null,
    condition: row.condition || "new",
    recordedAt: new Date(Number(row.recorded_at ?? row.recordedAt)).toISOString(),
  };
}

function toSummaryItem(formattedEntry) {
  if (!formattedEntry) return null;
  return {
    price: formattedEntry.bestPrice,
    store: formattedEntry.store,
    condition: formattedEntry.condition,
    bestOfferName: formattedEntry.bestOfferName,
    bestOfferUrl: formattedEntry.bestOfferUrl,
    recordedAt: formattedEntry.recordedAt,
  };
}

/**
 * Calcula resumen estadístico a partir de todas las entradas que cumplen el filtro.
 */
export function buildHistorySummary(allFormattedEntries, latestPrices = []) {
  const currentOffers = Array.isArray(latestPrices)
    ? latestPrices
        .map((entry) => entry?.bestPrice)
        .filter((price) => typeof price === "number" && price > 0)
    : [];

  const currentBestPrice =
    currentOffers.length > 0 ? Math.min(...currentOffers) : null;

  if (!allFormattedEntries || allFormattedEntries.length === 0) {
    return {
      entriesCount: 0,
      currentBestPrice,
      lowestEver: null,
      highestEver: null,
      lowestNewEver: null,
    };
  }

  let lowest = allFormattedEntries[0];
  let highest = allFormattedEntries[0];
  let lowestNew = null;

  for (const entry of allFormattedEntries) {
    if (entry.bestPrice < lowest.bestPrice) {
      lowest = entry;
    }
    if (entry.bestPrice > highest.bestPrice) {
      highest = entry;
    }
    if (
      typeof entry.bestNewPrice === "number" &&
      (!lowestNew || entry.bestNewPrice < lowestNew.bestNewPrice)
    ) {
      lowestNew = entry;
    }
  }

  return {
    entriesCount: allFormattedEntries.length,
    currentBestPrice,
    lowestEver: toSummaryItem(lowest),
    highestEver: toSummaryItem(highest),
    lowestNewEver: lowestNew
      ? {
          price: lowestNew.bestNewPrice,
          store: lowestNew.store,
          recordedAt: lowestNew.recordedAt,
        }
      : null,
  };
}

function safeParsePrices(rawJson) {
  if (Array.isArray(rawJson)) return rawJson;
  if (typeof rawJson !== "string") return [];
  try {
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Adaptador en memoria compatible con Maps existentes (útil para tests unitarios).
 */
export function createMemoryStorage({
  prices = new Map(),
  updates = new Map(),
  history = [],
} = {}) {
  let nextId = history.length + 1;

  return {
    kind: "memory",
    ...linkStorage(),
    async init() {},
    async close() {},
    async getAllGameStates() {
      const states = new Map();
      const gameIds = new Set([...prices.keys(), ...updates.keys()]);
      for (const gameId of gameIds) {
        states.set(gameId, {
          prices: prices.get(gameId) || [],
          lastUpdate: updates.get(gameId) ?? null,
        });
      }
      const cutoff = catalogCutoff();
      const snapshots = new Map();
      for (const entry of history) {
        if (entry.format === "digital" || !(entry.bestNewPrice > 0)) continue;
        const key = `${entry.gameId}:${entry.recordedAt}`;
        const previous = snapshots.get(key);
        if (!previous || entry.bestNewPrice < previous.price) {
          snapshots.set(key, {
            game_id: entry.gameId,
            sample_time: entry.recordedAt < cutoff ? 0 : entry.recordedAt,
            price: entry.bestNewPrice,
          });
        }
      }
      return attachPriceTrends(states, snapshots.values());
    },
    async getGameState(gameId) {
      return {
        prices: prices.get(gameId) || [],
        lastUpdate: updates.get(gameId) ?? null,
      };
    },
    async saveGamePrices(gameId, successfulStores, updatedAtMs = Date.now(), changed = successfulStores, recordedAt = updatedAtMs) {
      prices.set(gameId, successfulStores);
      updates.set(gameId, updatedAtMs);

      const records = extractHistoryRecords(gameId, changed, recordedAt);
      for (const record of records) {
        history.push({
          id: nextId++,
          ...record,
        });
      }
    },
    async getDailyPrices(gameId, since) {
      const rows = history.filter(r => r.gameId === gameId && r.recordedAt >= since);
      const days = new Map();
      for (const r of rows) {
        const day = chileDay.format(r.recordedAt);
        const format = r.format || "physical";
        const key = [day, format, r.store].join("|");
        const current = days.get(key);
        if (!current || current.bestPrice > r.bestPrice) days.set(key, {
          day, format, store: r.store, bestPrice: r.bestPrice, bestNewPrice: current?.bestNewPrice ?? null
        });
        const entry = days.get(key);
        if (r.bestNewPrice) entry.bestNewPrice = Math.min(entry.bestNewPrice || Infinity, r.bestNewPrice);
      }
      return [...days.values()];
    },
    async getPriceHistory(gameId, rawQuery = {}) {
      const { store, sinceMs, limit, order } = normalizeHistoryQuery(rawQuery);
      const format = rawQuery.format === "digital" ? "digital" : "physical";
      const matching = history
        .filter((item) => {
          if ((item.format || "physical") !== format || item.gameId !== gameId) return false;
          if (store && item.store.toLowerCase() !== store) return false;
          if (sinceMs !== null && item.recordedAt < sinceMs) return false;
          return true;
        })
        .map(formatHistoryRow);

      const sorted = [...matching].sort((a, b) => {
        const diff = new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime();
        if (diff !== 0) return order === "desc" ? -diff : diff;
        return order === "desc" ? b.id - a.id : a.id - b.id;
      });

      const latestPrices = prices.get(gameId) || [];
      return {
        history: sorted.slice(0, limit),
        summary: buildHistorySummary(matching, splitFormats(latestPrices).filter(p => p.format === format)),
      };
    },
  };
}

/**
 * Persistencia local con SQLite nativo de Node.js (node:sqlite).
 */
export function createSqliteStorage({ filePath = DEFAULT_SQLITE_PATH } = {}) {
  let db = null;
  let initPromise = null;

  function ensureDb() {
    if (!db) {
      if (filePath !== ":memory:") {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
      }
      db = new DatabaseSync(filePath);
      db.function("chile_day", value => chileDay.format(Number(value)));
      if (filePath !== ":memory:") {
        db.exec("PRAGMA journal_mode = WAL;");
      }
      db.exec(`
        ${linkSchema}
          ${accountSchema}
        CREATE TABLE IF NOT EXISTS game_snapshots (
          game_id INTEGER PRIMARY KEY,
          prices_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS price_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          game_id INTEGER NOT NULL,
          store TEXT NOT NULL,
          best_price INTEGER NOT NULL,
          best_new_price INTEGER,
          currency TEXT NOT NULL DEFAULT 'CLP',
          offers_count INTEGER NOT NULL DEFAULT 1,
          best_offer_name TEXT,
          best_offer_url TEXT,
          condition TEXT NOT NULL DEFAULT 'new',
          recorded_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_price_history_game_time
          ON price_history (game_id, recorded_at, id);
      `);
      if (!db.prepare("PRAGMA table_info(price_history)").all().some(column => column.name === "format")) {
        db.exec("ALTER TABLE price_history ADD COLUMN format TEXT NOT NULL DEFAULT 'physical'");
      }
    }
    return db;
  }

  return {
    kind: "sqlite",
    ...linkStorage((sql, values) => ensureDb().prepare(sql.replace(/\$(\d+)/g, "?$1"))
      .all(Object.fromEntries(values.map((value, i) => [String(i + 1), value])))),
    filePath,
    async init() {
      if (!initPromise) {
        initPromise = Promise.resolve().then(() => {
          ensureDb();
        });
      }
      return initPromise;
    },
    async close() {
      if (db) {
        db.close();
        db = null;
        initPromise = null;
      }
    },
    async getAllGameStates() {
      const database = ensureDb();
      const rows = database
        .prepare("SELECT game_id, prices_json, updated_at FROM game_snapshots")
        .all();

      const states = new Map();
      for (const row of rows) {
        states.set(Number(row.game_id), {
          prices: safeParsePrices(row.prices_json),
          lastUpdate: Number(row.updated_at),
        });
      }
      const snapshots = database.prepare(catalogHistorySql).all(catalogCutoff());
      return attachPriceTrends(states, snapshots);
    },
    async getGameState(gameId) {
      const database = ensureDb();
      const row = database
        .prepare(
          "SELECT prices_json, updated_at FROM game_snapshots WHERE game_id = ?"
        )
        .get(gameId);

      if (!row) {
        return { prices: [], lastUpdate: null };
      }

      return {
        prices: safeParsePrices(row.prices_json),
        lastUpdate: Number(row.updated_at),
      };
    },
    async saveGamePrices(gameId, successfulStores, updatedAtMs = Date.now(), changed = successfulStores, recordedAt = updatedAtMs) {
      const database = ensureDb();
      const records = extractHistoryRecords(gameId, changed, recordedAt);
      const pricesJson = JSON.stringify(successfulStores);

      const upsertSnapshot = database.prepare(`
        INSERT INTO game_snapshots (game_id, prices_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(game_id) DO UPDATE SET
          prices_json = excluded.prices_json,
          updated_at = excluded.updated_at
      `);

      const insertHistory = database.prepare(`
        INSERT INTO price_history (
          game_id, store, best_price, best_new_price, currency,
          offers_count, best_offer_name, best_offer_url, condition, recorded_at, format
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      database.exec("BEGIN");
      try {
        upsertSnapshot.run(gameId, pricesJson, updatedAtMs);
        for (const rec of records) {
          insertHistory.run(
            rec.gameId,
            rec.store,
            rec.bestPrice,
            rec.bestNewPrice,
            rec.currency,
            rec.offersCount,
            rec.bestOfferName,
            rec.bestOfferUrl,
            rec.condition,
            rec.recordedAt, rec.format
          );
        }
        database.exec("COMMIT");
      } catch (err) {
        database.exec("ROLLBACK");
        throw err;
      }
    },
    async getDailyPrices(gameId, since) {
      const db = ensureDb();
      return db.prepare(`SELECT chile_day(recorded_at) AS day, format, store,
        MIN(best_price) AS bestPrice, MIN(best_new_price) AS bestNewPrice
        FROM price_history WHERE game_id = ? AND recorded_at >= ?
        GROUP BY day, format, store ORDER BY day`).all(gameId, since);
    },
    async getPriceHistory(gameId, rawQuery = {}) {
      const database = ensureDb();
      const { store, sinceMs, limit, order } = normalizeHistoryQuery(rawQuery);
      const format = rawQuery.format === "digital" ? "digital" : "physical";

      const conditions = ["game_id = ?", "format = ?"];
      const params = [gameId, format];

      if (store) {
        conditions.push("LOWER(store) = ?");
        params.push(store);
      }
      if (sinceMs !== null) {
        conditions.push("recorded_at >= ?");
        params.push(sinceMs);
      }

      const whereClause = conditions.join(" AND ");
      const direction = order === "desc" ? "DESC" : "ASC";

      const allRows = database
        .prepare(
          `SELECT * FROM price_history WHERE ${whereClause} ORDER BY recorded_at ${direction}, id ${direction}`
        )
        .all(...params);

      const formattedAll = allRows.map(formatHistoryRow);
      const snapshotRow = database
        .prepare("SELECT prices_json FROM game_snapshots WHERE game_id = ?")
        .get(gameId);
      const latestPrices = snapshotRow ? safeParsePrices(snapshotRow.prices_json) : [];

      return {
        history: formattedAll.slice(0, limit),
        summary: buildHistorySummary(formattedAll, splitFormats(latestPrices).filter(p => p.format === format)),
      };
    },
  };
}

export function resolvePostgresSsl(
  connectionString,
  explicitSsl,
  envSsl = process.env.DATABASE_SSL
) {
  if (explicitSsl !== undefined) return explicitSsl;
  if (!connectionString) return false;

  if (envSsl !== undefined && envSsl !== "") {
    return ["false", "0", "no", "off"].includes(String(envSsl).toLowerCase())
      ? false
      : { rejectUnauthorized: false };
  }

  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
    if (sslMode === "disable") return false;
    if (sslMode && sslMode !== "allow" && sslMode !== "prefer") {
      return { rejectUnauthorized: false };
    }

    const host = parsed.hostname.toLowerCase();
    // Hosts locales o internos de Render (ej. dpg-xxx-a sin dominio) no usan SSL
    if (host === "localhost" || host === "127.0.0.1" || !host.includes(".")) {
      return false;
    }
  } catch {
    if (
      connectionString.includes("sslmode=disable") ||
      connectionString.includes("localhost") ||
      connectionString.includes("127.0.0.1")
    ) {
      return false;
    }
  }

  return { rejectUnauthorized: false };
}

/**
 * Persistencia externa con PostgreSQL (ideal para Render / Neon / Supabase).
 */
export function createPostgresStorage({
  connectionString = process.env.DATABASE_URL,
  ssl,
  pool: customPool,
} = {}) {
  const pool =
    customPool ||
    new Pool({
      connectionString,
      max: 4,
      ssl: resolvePostgresSsl(connectionString, ssl),
    });

  let initPromise = null;

  async function ensureInit() {
    if (!initPromise) {
      initPromise = (async () => {
        await pool.query(`
          ${linkSchema}
          ${accountSchema}
          CREATE TABLE IF NOT EXISTS game_snapshots (
            game_id INTEGER PRIMARY KEY,
            prices_json JSONB NOT NULL,
            updated_at BIGINT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS price_history (
            id SERIAL PRIMARY KEY,
            game_id INTEGER NOT NULL,
            store TEXT NOT NULL,
            best_price INTEGER NOT NULL,
            best_new_price INTEGER,
            currency TEXT NOT NULL DEFAULT 'CLP',
            offers_count INTEGER NOT NULL DEFAULT 1,
            best_offer_name TEXT,
            best_offer_url TEXT,
            condition TEXT NOT NULL DEFAULT 'new',
            recorded_at BIGINT NOT NULL
          );

          ALTER TABLE price_history ADD COLUMN IF NOT EXISTS format TEXT NOT NULL DEFAULT 'physical';
          CREATE INDEX IF NOT EXISTS idx_price_history_game_time
            ON price_history (game_id, recorded_at, id);
        `);
      })();
    }
    return initPromise;
  }

  return {
    kind: "postgres",
    ...linkStorage(async (sql, values) => {
      await ensureInit();
      return (await pool.query(sql, values)).rows;
    }),
    async init() {
      return ensureInit();
    },
    async close() {
      await pool.end();
      initPromise = null;
    },
    async getAllGameStates() {
      await ensureInit();
      const { rows } = await pool.query(
        "SELECT game_id, prices_json, updated_at FROM game_snapshots"
      );
      const states = new Map();
      for (const row of rows) {
        states.set(Number(row.game_id), {
          prices: safeParsePrices(row.prices_json),
          lastUpdate: Number(row.updated_at),
        });
      }
      const snapshots = await pool.query(catalogHistorySql.replace("?", "$1"), [catalogCutoff()]);
      return attachPriceTrends(states, snapshots.rows);
    },
    async getGameState(gameId) {
      await ensureInit();
      const { rows } = await pool.query(
        "SELECT prices_json, updated_at FROM game_snapshots WHERE game_id = $1",
        [gameId]
      );
      if (rows.length === 0) {
        return { prices: [], lastUpdate: null };
      }
      return {
        prices: safeParsePrices(rows[0].prices_json),
        lastUpdate: Number(rows[0].updated_at),
      };
    },
    async saveGamePrices(gameId, successfulStores, updatedAtMs = Date.now(), changed = successfulStores, recordedAt = updatedAtMs) {
      await ensureInit();
      const records = extractHistoryRecords(gameId, changed, recordedAt);
      const client = await pool.connect();

      try {
        await client.query("BEGIN");
        await client.query(
          `
          INSERT INTO game_snapshots (game_id, prices_json, updated_at)
          VALUES ($1, $2::jsonb, $3)
          ON CONFLICT (game_id) DO UPDATE SET
            prices_json = EXCLUDED.prices_json,
            updated_at = EXCLUDED.updated_at
          `,
          [gameId, JSON.stringify(successfulStores), updatedAtMs]
        );

        for (const rec of records) {
          await client.query(
            `
            INSERT INTO price_history (
              game_id, store, best_price, best_new_price, currency,
              offers_count, best_offer_name, best_offer_url, condition, recorded_at, format
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            `,
            [
              rec.gameId,
              rec.store,
              rec.bestPrice,
              rec.bestNewPrice,
              rec.currency,
              rec.offersCount,
              rec.bestOfferName,
              rec.bestOfferUrl,
              rec.condition,
              rec.recordedAt, rec.format,
            ]
          );
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    async getDailyPrices(gameId, since) {
      await ensureInit();
      const { rows } = await pool.query(`SELECT
        to_char(to_timestamp(recorded_at / 1000.0) AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD') AS day,
        format, store, MIN(best_price) AS "bestPrice", MIN(best_new_price) AS "bestNewPrice"
        FROM price_history WHERE game_id = $1 AND recorded_at >= $2
        GROUP BY day, format, store ORDER BY day`, [gameId, since]);
      return rows;
    },
    async getPriceHistory(gameId, rawQuery = {}) {
      await ensureInit();
      const { store, sinceMs, limit, order } = normalizeHistoryQuery(rawQuery);
      const format = rawQuery.format === "digital" ? "digital" : "physical";

      const conditions = ["game_id = $1", "format = $2"];
      const params = [gameId, format];
      let paramIdx = 3;

      if (store) {
        conditions.push(`LOWER(store) = $${paramIdx++}`);
        params.push(store);
      }
      if (sinceMs !== null) {
        conditions.push(`recorded_at >= $${paramIdx++}`);
        params.push(sinceMs);
      }

      const whereClause = conditions.join(" AND ");
      const direction = order === "desc" ? "DESC" : "ASC";

      // Transfer only the requested page and the three rows needed for the summary.
      const { rows } = await pool.query(
        `WITH ranked AS (
          SELECT id, COUNT(*) OVER () AS total,
            ROW_NUMBER() OVER (ORDER BY recorded_at ${direction}, id ${direction}) AS position,
            ROW_NUMBER() OVER (ORDER BY best_price, recorded_at ${direction}, id ${direction}) AS low_rank,
            ROW_NUMBER() OVER (ORDER BY best_price DESC, recorded_at ${direction}, id ${direction}) AS high_rank,
            ROW_NUMBER() OVER (ORDER BY best_new_price NULLS LAST, recorded_at ${direction}, id ${direction}) AS new_rank
          FROM price_history WHERE ${whereClause}
        )
        SELECT h.*, ranked.total, ranked.position
        FROM ranked JOIN price_history h ON h.id = ranked.id
        WHERE ranked.position <= $${paramIdx} OR low_rank = 1 OR high_rank = 1 OR new_rank = 1
        ORDER BY ranked.position`,
        [...params, limit]
      );

      const formatted = rows.map(formatHistoryRow);
      const { rows: snapRows } = await pool.query(
        "SELECT prices_json FROM game_snapshots WHERE game_id = $1",
        [gameId]
      );
      const latestPrices =
        snapRows.length > 0 ? safeParsePrices(snapRows[0].prices_json) : [];

      const summary = buildHistorySummary(formatted, splitFormats(latestPrices).filter(p => p.format === format));
      summary.entriesCount = Number(rows[0]?.total ?? formatted.length);
      return { history: formatted.slice(0, limit), summary };
    },
  };
}

/**
 * Crea el backend de persistencia según variables de entorno:
 * - Si DATABASE_URL está definida -> PostgreSQL
 * - De lo contrario -> SQLite local (SQLITE_PATH o data/cotizaciones.sqlite)
 */
export function createStorageFromEnv() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    return createPostgresStorage({ connectionString: databaseUrl });
  }

  const sqlitePath = process.env.SQLITE_PATH?.trim() || DEFAULT_SQLITE_PATH;
  return createSqliteStorage({ filePath: sqlitePath });
}
