export const linkSchema = `CREATE TABLE IF NOT EXISTS product_links (
  game_id INTEGER NOT NULL, store TEXT NOT NULL, url TEXT NOT NULL,
  status TEXT, checked BIGINT, last_price INTEGER, verified BIGINT,
  PRIMARY KEY (game_id, store)
);`;

export function linkStorage(query) {
  const memory = query ? null : new Map();
  return {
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
