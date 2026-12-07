/**
 * Sniper.cl — Buscador por nombre de producto (Shopify).
 */

import { createShopifySearch, parseShopifySuggestJson } from "./shopify.js";

const SNIPER_BASE_URL = "https://sniper.cl";

/**
 * Parsea la respuesta JSON de /search/suggest.json de Sniper.cl.
 */
export function parseSniperSuggestJson(payload) {
  return parseShopifySuggestJson(payload, {
    baseUrl: SNIPER_BASE_URL,
    seller: "Sniper",
  });
}

/**
 * Busca un juego en Sniper.cl por nombre y retorna resultados con precios.
 *
 * @param {string} query - Nombre del juego + plataforma (ej: "Spider-Man 2 PS5")
 * @returns {Promise<{store: string, query: string, results: Array, success: boolean}>}
 */
export const searchSniper = createShopifySearch({
  store: "sniper",
  label: "Sniper",
  baseUrl: SNIPER_BASE_URL,
  seller: "Sniper",
});
