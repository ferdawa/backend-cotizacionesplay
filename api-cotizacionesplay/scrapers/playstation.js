import { games } from "../db/games.js";
import { isRelevantResult } from "./queries.js";

const base = "https://store.playstation.com/es-cl/product/";
// Public product pages verified against the Chilean store. Never substitute an upgrade.
const products = {
  2: "UP1477-PPSA02571_00-AW2DELUXEEDITION",
  3: "UP9000-PPSA08329_00-GOWRAGNAROK00000",
  4: "UP9000-PPSA03016_00-MARVELSPIDERMAN2",
  5: "UP8737-PPSA28416_00-SWGALACTICRACER1",
  6: "EP1004-PPSA01547_00-GTAVISTANDARD001",
  7: "UP9000-PPSA03671_00-MARVELSWOLVERINE",
  8: "JP9000-PPSA02015_00-DS2OTB0000000001",
  9: "UP0102-PPSA07862_00-MHWILDSSTANDARD0",
  10: "UP0001-PPSA20396_00-GAME000000000000",
  11: "UP9000-PPSA26344_00-GHOST2CE00000000",
  12: "JP0101-PPSA33286_00-TOWNFALLSIEJ0000",
  13: "UP9000-PPSA01413_00-HELLDIVERS200000",
  14: "EP0001-PPSA28183_00-GAME000000000000",
  15: "UP4433-PPSA17221_00-MINECRAFTPS50000",
  16: "UP4433-CUSA00744_00-MINECRAFTPS40001",
  17: "UP9000-PPSA10662_00-THELASTOFUSPART2",
  18: "UP0700-PPSA04610_00-ELDENRING0000000",
  19: "UP9000-PPSA13196_00-STELLARBLADE0000",
  20: "UP0006-PPSA27360_00-26STANDARDBUNDLE",
  21: "UP9000-PPSA21564_00-0000000000000000",
  22: "JP0101-PPSA15304_00-MGSDELTAMAINGAME",
  23: "JP0101-PPSA21159_00-MAINGAME00000000",
};

export function officialPage(game) {
  const seed = games.find(g => g.name === game.name && g.platform === game.platform);
  return products[seed?.id] ? base + products[seed.id] : null;
}

let rate, retry = 0;
export async function exchange() {
  if (Date.now() < retry) return rate;
  retry = Date.now() + 300000;
  rate = null;
  try {
    const response = await fetch("https://api.frankfurter.dev/v2/rate/USD/CLP", { signal: AbortSignal.timeout(6500) });
    if (!response.ok) return null;
    const data = await response.json();
    const age = Date.now() - Date.parse(data.date);
    if (data.base === "USD" && data.quote === "CLP" && Number.isFinite(data.rate) &&
        data.rate > 0 && age >= -86400000 && age < 7 * 86400000) {
      rate = { rate: data.rate, date: data.date };
      retry = Date.now() + 3600000;
    }
  } catch { /* Keep the original USD quote when conversion is unavailable. */ }
  return rate;
}

export function digitalOffer(product, url, game, fx) {
  const { name, offers } = product;
  if (!name || /upgrade|mejora a |paquete de monedas|demo\b|\bDLC\b|\bFC Points\b|\btokens\b|pase de temporada|supercréditos/i.test(name) ||
      (url !== officialPage(game) && ![game.name, ...(game.aliases || [])].some(q => isRelevantResult(name, game, q))))
    throw Error("Título o plataforma incompatible");
  const amount = Number(offers?.price);
  if (!Number.isFinite(amount) || amount <= 0 || !["USD","CLP"].includes(offers?.priceCurrency) ||
      /OutOfStock|SoldOut|Discontinued/i.test(offers.availability)) throw Error("Sin precio de compra");
  const result = { name, url, format: "digital", seller: "PlayStation Store", currency: "CLP" };
  if (offers.priceCurrency === "CLP") return { ...result, price: Math.round(amount) };
  return { ...result, originalUSD: amount, fx, price: fx ? Math.round(amount * fx.rate) : null };
}
