-- Which model runs one agent process (memory extraction first) for one
-- account member, apart from the chat model. A row is written only after the
-- process's eval suite passed on that model: the evidence is kept beside it,
-- and a row whose suite version is older than the code's is ignored, so a
-- changed suite asks for a fresh eval before the model is used again.
--
--   model     'hosted' or {"instanceId","model","reasoningEffort"?}: one of
--             the member's own subscriptions, which belong to the member.
--   evidence  {suite, version, passed, total, label, ranAt} from the eval run.
CREATE TABLE IF NOT EXISTS agent_process_models (
  account_id UUID NOT NULL,
  user_id UUID NOT NULL,
  process TEXT NOT NULL CHECK (process ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
  model JSONB NOT NULL,
  evidence JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id, process),
  FOREIGN KEY (account_id, user_id) REFERENCES account_users(account_id, user_id) ON DELETE CASCADE
);
