/**
 * 8-Bits.cl — Buscador por nombre de producto (Shopify, juegos físicos).
 */

import { createShopifySearch } from "./shopify.js";

/**
 * Busca un juego en 8-Bits.cl por nombre y retorna resultados con precios.
 */
export const search8Bits = createShopifySearch({
  store: "8bits",
  label: "8-Bits",
  baseUrl: "https://www.8-bits.cl",
  seller: "8-Bits",
});
