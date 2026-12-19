-- Human-created recurring work uses the normal durable request queue. Each
-- occurrence and its request are committed atomically; no replay after dispatch.
CREATE TABLE IF NOT EXISTS agent_schedules (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
 prompt TEXT NOT NULL CHECK(length(prompt) BETWEEN 1 AND 4000),
 schedule JSONB NOT NULL,
 permission_mode TEXT NOT NULL DEFAULT 'READ_ONLY' CHECK(permission_mode IN ('READ_ONLY','ASSISTED')),
 deleted_at TIMESTAMPTZ NULL,
 enabled BOOLEAN NOT NULL DEFAULT true,
 remaining_runs INTEGER NOT NULL CHECK(remaining_runs BETWEEN 0 AND 10000),
 approved_runs INTEGER NOT NULL CHECK(approved_runs BETWEEN 1 AND 10000),
 selection JSONB NULL,
 next_run_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(id,account_id,user_id,business_id),
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_schedules_due ON agent_schedules(next_run_at) WHERE enabled;
CREATE TABLE IF NOT EXISTS agent_schedule_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 schedule_id UUID NOT NULL REFERENCES agent_schedules(id) ON DELETE CASCADE,
 due_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('QUEUED','SKIPPED','PAUSED')),
 reason TEXT NULL,
 request_id UUID NULL REFERENCES agent_request_jobs(request_id) ON DELETE SET NULL,
 conversation_id UUID NULL REFERENCES agent_conversations(id) ON DELETE SET NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(schedule_id,due_at)
);
