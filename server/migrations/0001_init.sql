CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  invite_code TEXT UNIQUE,
  token_hash TEXT,
  device TEXT,
  os TEXT,
  version TEXT,
  created_at INTEGER NOT NULL,
  joined_at INTEGER,
  last_seen INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX users_token ON users (token_hash);

CREATE TABLE usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,            -- 'stt' or 'llm'
  audio_seconds REAL NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  words INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX usage_user_at ON usage (user_id, at);
CREATE INDEX usage_at ON usage (at);

CREATE TABLE dictionary (
  word TEXT PRIMARY KEY COLLATE NOCASE,
  sounds_like TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE snippets (
  trigger TEXT PRIMARY KEY COLLATE NOCASE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO dictionary (word, sounds_like, created_at) VALUES
  ('Volopay', '["volo pay","wallow pay"]', unixepoch() * 1000),
  ('Oxso', '["ox so","oxo"]', unixepoch() * 1000);
