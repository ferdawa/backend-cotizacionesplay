import { appendFileSync } from "node:fs";
import { DEFAULT_STORES } from "../server.js";

// Fixed fixtures independent of the current catalog. Never save prices.
async function check(store) {
  if (store.manualOnly) return "Solo enlaces manuales";
  const first = store.name === "abc" ? "EA Sports FC 25" : store.name === "mathogames" ? "Silent Hill Townfall" : "Ghost of Yotei";
  for (const name of [first, "Minecraft"]) {
    const game = { name, platform: "PS5" };
    const response = await store.search(name + " PS5", game);
    if (!response?.success) throw new Error(response?.error || "Consulta fallida");
    if (!Array.isArray(response.results)) return "Formato inesperado";
    if (!response.results.length) continue;
    const valid = response.results.some(item =>
      typeof item?.name === "string" && item.name.trim() &&
      Number.isFinite(item.price) && item.price > 0 &&
      /^https?:\/\//i.test(item.url)
    );
    return valid ? "OK" : "Revisar nombre, precio o enlace";
  }
  if (["abc", "lider", "hites"].includes(store.name)) return "Sin stock en la muestra";
  return "Sin resultados para ambos juegos. Revisar stock o selectores";
}

const report = ["| Tienda | Diagnóstico |", "|---|---|"];
for (const store of DEFAULT_STORES) {
  let status;
  try {
    status = await check(store);
  } catch (error) {
    status = /403|429|cloudflare|restringido/i.test(error.message)
      ? "Acceso restringido o límite de solicitudes"
      : "Error de conexión o del scraper";
  }
  report.push('| ' + store.name + ' | ' + status + ' |');
  if (status === "Solo enlaces manuales") continue;
  if (status.startsWith("Acceso restringido") || status === "Sin stock en la muestra") {
    console.warn("::warning title=" + store.name + "::" + status);
  } else if (status !== "OK") {
    console.error("::error title=" + store.name + "::" + status);
    process.exitCode = 1;
  }
}
console.log(report.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.join("\n") + "\n");
}
