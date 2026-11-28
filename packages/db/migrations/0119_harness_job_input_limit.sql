-- A bridge job's input could reach 150,000 bytes as stored, while the API
-- allows up to 300,000 (HARNESS_INPUT_LIMIT, measured as compact JSON; the
-- stored jsonb text is larger still). A long research turn on a subscription
-- (about 16 tool calls in) crossed the stored limit: the insert failed, the
-- failure surfaced as "provider unavailable", and the turn ended with
-- "the provider stopped after research; this answer may be incomplete".
--
-- The stored limit now sits above the API's own, at the bridge's 500,000-byte
-- read ceiling, so the API's check (which asks the agent to shorten its
-- notes) is always the one that decides. Replay-safe.
ALTER TABLE agent_harness_jobs DROP CONSTRAINT IF EXISTS agent_harness_jobs_input_check;
ALTER TABLE agent_harness_jobs ADD CONSTRAINT agent_harness_jobs_input_check CHECK (octet_length(input::text) <= 500000);
