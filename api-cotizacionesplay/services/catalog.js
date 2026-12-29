import { installReview } from "./review.js";
import { platforms, excluded, cleanPrices } from "./discovery.js";
function clean(value, limit) {
  if (typeof value !== "string" || value.length > limit || /[\x00-\x1f]/.test(value)) throw Error("Texto inválido o demasiado largo.");
  return value.trim().replace(/\s+/g, " ");
}

function normalizeGame(body, id) {
  const title = clean(body?.title ?? body?.name, 150);
  const edition = clean(body.edition ?? "", 70);
  const platform = body.platform;
  if (!/[\p{L}\d]/u.test(title) || !platforms.includes(platform) || excluded.test(title+" "+(body.edition||""))) throw Error("Revisa el título y la plataforma.");
  const image = clean(body.image ?? "", 1500);
  if (image && !image.startsWith("/static/")) {
    let url;
    try { url = new URL(image); } catch { /* handled below */ }
    if (url?.protocol !== "https:" || url.username || url.password) throw Error("Usa una portada HTTPS o /static/.");
  }
  const raw = body.aliases ?? [];
  if (!Array.isArray(raw) || raw.length > 8) throw Error("Se permiten hasta ocho alias.");
  const aliases = [...new Set(raw.map(alias => clean(alias, 150)).filter(Boolean))];
  const name = [title, edition].filter(Boolean).join(" ");
  const releaseDate = body.releaseDate ?? "";
  if (releaseDate !== "" && (typeof releaseDate !== "string" ||
      !/^\d{4}-\d\d-\d\d$/.test(releaseDate) ||
      !Number.isFinite(Date.parse(releaseDate)) ||
      new Date(releaseDate).toISOString().slice(0, 10) !== releaseDate)) {
    throw Error("Fecha de lanzamiento inválida.");
  }
  const genre = clean(body.genre ?? "", 70);
  const developer = clean(body.developer ?? "", 100);
  const extra=Object.fromEntries(["players","publisher","languages","rating"].map(k=>[k,clean(body[k]??"",100)]));
  return { ...extra,id, name, title, edition, image, platform, genre, developer, aliases, releaseDate, preorder: body.preorder === true };
}

// Use the same slug as the public game route.
function slug(game) {
  return (game.name + "-" + game.platform).normalize("NFD")
    .replace(/[\u0300-\u036f']/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

export function installCatalog(app, authorize, catalog, storage, { updater, ids, stores }) {
  const path = "/api/admin/games";
  let writing = false;
  installReview(app,authorize,catalog,storage,{stores,updater},async ({game,offers})=>{
    if(writing)return false;
    const id=Math.max(0,...ids)+1;
    const prices=cleanPrices(offers);
    if(!prices.length)return false;
    let validated;
    try{validated=normalizeGame(game,id);}catch{return false;}
    const entry={...game,...validated};
    if(catalog.some(g=>slug(g)===slug(entry)))return false;
    writing=true;
    try{
      await storage.saveCatalogEntry(entry);
      ids.add(id);
      catalog.push(entry);
      await storage.saveGamePrices(id,prices,Math.max(...prices.map(p=>p.results[0].verifiedAt)));
      return true;
    }finally{writing=false;}
  });
  async function change(req, res) {
    const create = req.method === "POST";
    const id = create ? Math.max(0, ...ids) + 1 : Number(req.params.id);
    const index = catalog.findIndex(game => game.id === id);
    if (!create && index < 0) return res.status(404).json({ error: "Juego inexistente." });
    const status = updater.getStatus();
    if (writing || status.inFlightGameIds.includes(id))
      return res.status(409).json({ error: "Actualización en curso. Vuelve a guardar cuando termine." });
    const remove = req.method === "DELETE";
    let game;
    try {
      game = remove ? { id, deleted: true } : normalizeGame(req.body, id);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    if (!remove && catalog.some(g => g.id !== id && slug(g) === slug(game)))
      return res.status(409).json({ error: "Este título, edición y plataforma ya existen." });
    writing = true;
    try {
      await storage.saveCatalogEntry(game);
      ids.add(id);
      if (remove) catalog.splice(index, 1);
      else if (create) catalog.push(game);
      else catalog[index] = game;
      res.status(create ? 201 : 200).json(game);
    } finally { writing = false; }
  }
  app.post(path, authorize, change);
  app.put(path + "/:id", authorize, change);
  app.delete(path + "/:id", authorize, change);
  app.get("/api/admin/health", authorize, (req, res) => {
    const { nodeRssMiB, activeGameId, queuedGameIds, isUpdatingAll } = updater.getStatus();
    res.json({ nodeRssMiB, activeGameId, queuedGameIds, isUpdatingAll, stores: updater.storeHealth() });
  });
  app.post(path + "/:id/stores/:store/update", authorize, async (req, res) => {
    const game = catalog.find(g => g.id === Number(req.params.id));
    const store = stores.find(s => s.name === req.params.store);
    if (!game || !store) return res.status(404).json({ error: "Juego o tienda inexistente." });
    const task = !writing && updater.updateStore(game, store);
    if (!task) return res.status(409).json({ error: "Ya se está actualizando este juego." });
    const { results: [result] } = await task;
    res.json({ count: result.results.length, price: result.bestPrice, error: result.error });
  });
}
