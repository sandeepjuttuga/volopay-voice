-- Which app a dictation went into (e.g. "Slack"), for the personal stats page.
ALTER TABLE usage ADD COLUMN app TEXT;
CREATE INDEX IF NOT EXISTS usage_account_at ON usage (account_id, at);
