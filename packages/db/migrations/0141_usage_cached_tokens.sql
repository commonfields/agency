-- Input tokens a model read from its prompt cache, per turn, so Usage can show
-- the cache hit rate. Null when the provider did not report it.
ALTER TABLE agent_usage ADD COLUMN IF NOT EXISTS cached_tokens BIGINT CHECK (cached_tokens IS NULL OR cached_tokens >= 0);
