// Shared PostgreSQL and SQLite schema. Guest data never enters these tables.
export const accountSchema = `
CREATE TABLE IF NOT EXISTS cp_gmail (
  slot INTEGER PRIMARY KEY CHECK (slot=1),
  grant_data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cp_users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  verified INTEGER NOT NULL DEFAULT 0,
  version TEXT NOT NULL,
  CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS cp_tokens (
  digest TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  expires BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS cp_tokens_expiry ON cp_tokens(expires);
CREATE INDEX IF NOT EXISTS cp_tokens_owner ON cp_tokens(owner_id);
CREATE TABLE IF NOT EXISTS cp_preferences (
  owner_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL,
  favorite INTEGER NOT NULL DEFAULT 0,
  target INTEGER,
  mail INTEGER NOT NULL DEFAULT 0,
  notified INTEGER NOT NULL DEFAULT 0,
  unsubscribe TEXT UNIQUE,
  PRIMARY KEY(owner_id,game_id)
);
CREATE INDEX IF NOT EXISTS cp_active_alerts ON cp_preferences(game_id) WHERE mail=1;
CREATE TABLE IF NOT EXISTS cp_limits (
  bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires BIGINT NOT NULL
);
`;
