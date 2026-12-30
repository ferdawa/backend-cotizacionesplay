import { digitalLink } from "./discovery.js";
import { installCatalog } from "./catalog.js";
import { timingSafeEqual } from "node:crypto";
import { productUrl, readProduct } from "../scrapers/direct.js";

export async function probe(game, store, url, storage) {
  let item, status;
  try {
    item = await readProduct(store, url, game);
    status = item.price ? "Verificado" : "Sin conversión a CLP";
  } catch (e) {
    status = e.name === "TimeoutError" ? "Tiempo agotado" :
      /^(HTTP \d{3}$|Sin stock|Título o plataforma|Sin precio|Documento demasiado|Verificación requerida)/.test(e.message)
        ? e.message : "Error de lectura";
  }
  await storage.recordLink(game.id, store, url, status, item?.price);
  return { item, status };
}

export async function withProductLinks(game, stores, storage) {
  const links = await storage.getLinks?.(game.id);
  if (!links?.length) return stores;
  return stores.map(store => {
    const row = links.find(link => link.store === store.name);
    if (!row || digitalLink(row.url)) return store;
    let tried = false;
    return { ...store, hasLink: true, async search(query, target) {
      if (!tried) {
        tried = true;
        const { item, status } = await probe(game, store.name, row.url, storage);
        if (item) return { success: true, direct: true, results: [item] };
        if (store.manualOnly || store.name === "psstore" || /HTTP (403|429)|Verificación/.test(status)) return { success: false, error: status };
      }
      return store.search(query, target);
    }};
  });
}

export function installLinks(app, storage, catalog, token, options) {
  function authorize(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (!token || token.length < 32) return res.status(503).json({ error: "Configura ADMIN_TOKEN en el backend (mínimo 32 caracteres)." });
    const supplied = Buffer.from(req.get("Authorization") || "");
    const expected = Buffer.from("Bearer " + token);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
      return res.status(401).json({ error: "Clave incorrecta." });
    next();
  }

  app.get("/api/games/:id/links", async (req, res) => {
    const game = catalog.find(g => g.id === Number(req.params.id));
    if (!game) return res.sendStatus(404);
    res.set("Cache-Control", "no-store").json((await storage.getLinks(game.id)).filter(r=>r.store!=="psstore" && !digitalLink(r.url)));
  });
  options.gmail?.install(app,authorize);
  installCatalog(app, authorize, catalog, storage, options);
  app.get("/api/admin/session", authorize, (req, res) => res.sendStatus(204));
  const path = "/api/admin/games/:id/links/:store";
  function validate(req, res, next) {
    req.game = catalog.find(g => g.id === Number(req.params.id));
    if (!req.game || !options.stores.some(s => s.name === req.params.store)) return res.sendStatus(404);
    if (req.method !== "DELETE") {
      try { req.link = productUrl(req.params.store, req.body?.url);
        if(digitalLink(req.link)) return res.status(400).json({error:"Solo se admiten juegos físicos."}); }
      catch { return res.status(400).json({ error: "Usa la URL HTTPS completa de una ficha de esta tienda." }); }
    }
    next();
  }
  app.post(path + "/test", authorize, validate, async (req, res) => {
    res.json(await probe(req.game, req.params.store, req.link, storage));
  });
  for (const method of ["put", "delete"]) {
    app[method](path, authorize, validate, async (req, res) => {
      await storage.setLink(req.game.id, req.params.store, req.link);
      res.sendStatus(204);
    });
  }
}
