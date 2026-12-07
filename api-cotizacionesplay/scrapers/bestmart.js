/**
 * Bestmart.cl — Buscador por nombre de producto (Shopify, juegos físicos).
 */

import { createShopifySearch } from "./shopify.js";

/**
 * Busca un juego en Bestmart.cl por nombre y retorna resultados con precios.
 */
export const searchBestmart = createShopifySearch({
  store: "bestmart",
  label: "Bestmart",
  baseUrl: "https://www.bestmart.cl",
  seller: "Bestmart",
});
