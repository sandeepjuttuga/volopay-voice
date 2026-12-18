-- v2: public product. Accounts (email+password or Google), workspaces with their own admins,
-- desktop devices connected through the browser. Replaces the v1 invite-only tables
-- (no production data existed yet).
DROP TABLE IF EXISTS usage;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS dictionary;
DROP TABLE IF EXISTS snippets;
DROP TABLE IF EXISTS config;

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT COLLATE NOCASE,          -- e.g. company.com, for auto-join
  auto_join INTEGER NOT NULL DEFAULT 0,
  monthly_minutes INTEGER NOT NULL DEFAULT 120,
  modes TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  workspace_id TEXT REFERENCES workspaces(id),
  role TEXT,                           -- owner | admin | member (null when no workspace)
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE INDEX accounts_ws ON accounts (workspace_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  name TEXT,
  os TEXT,
  version TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE INDEX devices_account ON devices (account_id);

CREATE TABLE connect_requests (
  code TEXT PRIMARY KEY,
  device_name TEXT,
  os TEXT,
  version TEXT,
  created_at INTEGER NOT NULL,
  account_id TEXT,
  device_token TEXT                    -- handed to the app once, then the row is deleted
);

CREATE TABLE invites (
  token TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);
CREATE INDEX invites_ws ON invites (workspace_id);

-- owner_type: 'ws' (team) or 'acct' (personal)
CREATE TABLE words (
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  word TEXT NOT NULL COLLATE NOCASE,
  sounds_like TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_type, owner_id, word)
);

CREATE TABLE snippets (
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  trigger TEXT NOT NULL COLLATE NOCASE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_type, owner_id, trigger)
);

CREATE TABLE usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  workspace_id TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,                  -- stt | llm
  audio_seconds REAL NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  words INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX usage_account_at ON usage (account_id, at);
CREATE INDEX usage_ws_at ON usage (workspace_id, at);
