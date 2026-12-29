export const linkSchema = `CREATE TABLE IF NOT EXISTS review_data (
  item_key TEXT PRIMARY KEY, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS catalog_changes (
  game_id INTEGER PRIMARY KEY, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS product_links (
  game_id INTEGER NOT NULL, store TEXT NOT NULL, url TEXT NOT NULL,
  status TEXT, checked BIGINT, last_price INTEGER, verified BIGINT,
  PRIMARY KEY (game_id, store)
);`;

export function linkStorage(query) {
  const memory = query ? null : new Map();
  const changes = new Map(), reviews = new Map();
  return {
    accountQuery: query,
    async reviewItems() {
      if (memory) return new Map(reviews);
      const rows = await query("SELECT item_key,payload FROM review_data", []);
      return new Map(rows.map(row => [row.item_key, JSON.parse(row.payload)]));
    },
    async saveReview(key, value) {
      if (memory) return reviews.set(key,value);
      await query("INSERT INTO review_data(item_key,payload) VALUES ($1,$2) ON CONFLICT(item_key) DO UPDATE SET payload=excluded.payload", [key,JSON.stringify(value)]);
    },
    async catalogChanges() {
      if (memory) return [...changes.values()];
      const rows = await query("SELECT payload FROM catalog_changes ORDER BY game_id", []);
      return rows.map(row => JSON.parse(row.payload));
    },
    async saveCatalogEntry(game) {
      if (memory) return changes.set(game.id, game);
      await query(`INSERT INTO catalog_changes(game_id,payload) VALUES ($1,$2)
        ON CONFLICT(game_id) DO UPDATE SET payload=excluded.payload`, [game.id, JSON.stringify(game)]);
    },
    async linkedStores() {
      const rows=memory ? [...memory.values()] : await query("SELECT game_id,store FROM product_links",[]);
      return new Set(rows.map(r=>r.game_id+":"+r.store));
    },
    async getLinks(id) {
      if (memory) return [...memory.values()].filter(x => x.game_id === id);
      return query("SELECT * FROM product_links WHERE game_id=$1", [id]);
    },
    async setLink(id, store, url) {
      const key = id + store;
      if (!url) {
        if (memory) return memory.delete(key);
        return query("DELETE FROM product_links WHERE game_id=$1 AND store=$2", [id, store]);
      }
      if (memory) {
        if (memory.get(key)?.url !== url) memory.set(key, { game_id: id, store, url });
        return;
      }
      await query(`INSERT INTO product_links(game_id,store,url) VALUES ($1,$2,$3)
        ON CONFLICT(game_id,store) DO UPDATE SET url=excluded.url,status=NULL,checked=NULL,last_price=NULL,verified=NULL
        WHERE product_links.url <> excluded.url`, [id,store,url]);
    },
    async recordLink(id, store, url, status, amount = null) {
      const checked = Date.now();
      if (memory) {
        const row = memory.get(id + store);
        if (row?.url === url) Object.assign(row, { status, checked }, amount ? { last_price: amount, verified: checked } : {});
        return;
      }
      await query(`UPDATE product_links SET status=$4,checked=$5,
        last_price=COALESCE($6,last_price),verified=COALESCE($7,verified)
        WHERE game_id=$1 AND store=$2 AND url=$3`, [id,store,url,status,checked,amount,amount ? checked : null]);
    },
  };
}
