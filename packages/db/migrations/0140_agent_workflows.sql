-- Human-approved finite workflows use the existing durable agent request queue.
ALTER TABLE agent_request_jobs ADD COLUMN IF NOT EXISTS continuation_policy TEXT NOT NULL DEFAULT 'AUTO'
 CHECK(continuation_policy IN ('AUTO','REVIEW'));
-- Fence old worker replicas too: a rolling deployment cannot auto-continue these jobs.
CREATE OR REPLACE FUNCTION guard_agent_request_continuation_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.continuation_policy='REVIEW' AND NEW.continuation_policy<>'REVIEW' THEN
  RAISE EXCEPTION 'review-required requests cannot regain automatic continuation';
 END IF;
 IF NEW.continues_request_id IS NOT NULL AND EXISTS(
  SELECT 1 FROM agent_request_jobs WHERE request_id=NEW.continues_request_id AND continuation_policy='REVIEW'
 ) THEN RAISE EXCEPTION 'workflow continuations require a new human-reviewed run'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS agent_request_continuation_policy ON agent_request_jobs;
CREATE TRIGGER agent_request_continuation_policy BEFORE INSERT OR UPDATE ON agent_request_jobs
 FOR EACH ROW EXECUTE FUNCTION guard_agent_request_continuation_policy();
CREATE TABLE IF NOT EXISTS agent_workflows (
 id UUID PRIMARY KEY,
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 business_id UUID NOT NULL,
 definition JSONB NOT NULL CHECK(jsonb_typeof(definition)='object'),
 definition_hash TEXT NOT NULL CHECK(length(definition_hash)=64),
 hook_hash TEXT NULL CHECK(hook_hash IS NULL OR length(hook_hash)=64),
 enabled BOOLEAN NOT NULL DEFAULT true,
 deleted_at TIMESTAMPTZ NULL,
 remaining_runs INTEGER NOT NULL CHECK(remaining_runs BETWEEN 0 AND 100),
 next_run_at TIMESTAMPTZ NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(id,account_id,user_id,business_id),
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_workflows_due ON agent_workflows(next_run_at) WHERE enabled AND deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS agent_workflow_runs (
 id UUID PRIMARY KEY,
 workflow_id UUID NOT NULL REFERENCES agent_workflows(id) ON DELETE CASCADE,
 trigger_key TEXT NOT NULL CHECK(length(trigger_key) BETWEEN 1 AND 100),
 input_text TEXT NOT NULL CHECK(length(input_text)<=8000),
 status TEXT NOT NULL CHECK(status IN ('RUNNING','WAITING','PAUSED','COMPLETED','FAILED','CANCELLED','SKIPPED')),
 position INTEGER NOT NULL DEFAULT 0 CHECK(position BETWEEN 0 AND 12),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 reason TEXT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(workflow_id,trigger_key)
);
CREATE INDEX IF NOT EXISTS agent_workflow_runs_active ON agent_workflow_runs(updated_at) WHERE status='RUNNING';
CREATE TABLE IF NOT EXISTS agent_workflow_steps (
 run_id UUID NOT NULL REFERENCES agent_workflow_runs(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 11),
 status TEXT NOT NULL CHECK(status IN ('QUEUED','SUCCEEDED','WAITING','APPROVED','REJECTED','FAILED')),
 request_id UUID UNIQUE REFERENCES agent_request_jobs(request_id) ON DELETE SET NULL,
 conversation_id UUID REFERENCES agent_conversations(id) ON DELETE SET NULL,
 output_text TEXT NULL CHECK(length(output_text)<=8000),
 decided_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
 decided_at TIMESTAMPTZ NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(run_id,position)
);
CREATE TABLE IF NOT EXISTS agent_workflow_events (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 workflow_id UUID NOT NULL REFERENCES agent_workflows(id) ON DELETE CASCADE,
 run_id UUID NULL REFERENCES agent_workflow_runs(id) ON DELETE CASCADE,
 actor_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
 kind TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION guard_agent_workflow_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.account_id IS DISTINCT FROM OLD.account_id
 OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.business_id IS DISTINCT FROM OLD.business_id
 OR NEW.definition IS DISTINCT FROM OLD.definition OR NEW.definition_hash IS DISTINCT FROM OLD.definition_hash
 OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
  RAISE EXCEPTION 'workflow definition and ownership are immutable';
 END IF;
 IF NEW.remaining_runs>OLD.remaining_runs OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) THEN
  RAISE EXCEPTION 'workflow allowances cannot increase and removal is final';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS agent_workflow_binding ON agent_workflows;
CREATE TRIGGER agent_workflow_binding BEFORE UPDATE ON agent_workflows FOR EACH ROW EXECUTE FUNCTION guard_agent_workflow_binding();
CREATE OR REPLACE FUNCTION guard_agent_workflow_run_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.workflow_id IS DISTINCT FROM OLD.workflow_id OR NEW.trigger_key IS DISTINCT FROM OLD.trigger_key
 OR NEW.input_text IS DISTINCT FROM OLD.input_text OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
  RAISE EXCEPTION 'workflow run input and binding are immutable';
 END IF;
 IF OLD.status IN ('COMPLETED','FAILED','CANCELLED','SKIPPED') AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'terminal workflow runs cannot replay';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS agent_workflow_run_binding ON agent_workflow_runs;
CREATE TRIGGER agent_workflow_run_binding BEFORE UPDATE ON agent_workflow_runs FOR EACH ROW EXECUTE FUNCTION guard_agent_workflow_run_binding();
CREATE OR REPLACE FUNCTION guard_agent_workflow_step_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.position IS DISTINCT FROM OLD.position
 OR NEW.created_at IS DISTINCT FROM OLD.created_at
 OR (NEW.request_id IS DISTINCT FROM OLD.request_id AND NEW.request_id IS NOT NULL)
 OR (NEW.conversation_id IS DISTINCT FROM OLD.conversation_id AND NEW.conversation_id IS NOT NULL) THEN
  RAISE EXCEPTION 'workflow step receipt cannot be rebound';
 END IF;
 IF OLD.status IN ('SUCCEEDED','APPROVED','REJECTED','FAILED') AND
 (NEW.status IS DISTINCT FROM OLD.status OR NEW.output_text IS DISTINCT FROM OLD.output_text OR NEW.decided_at IS DISTINCT FROM OLD.decided_at) THEN
  RAISE EXCEPTION 'finished workflow step cannot replay or change output';
 END IF;
 IF NEW.status IN ('APPROVED','REJECTED') AND OLD.status='WAITING' AND (NEW.decided_by IS NULL OR NEW.decided_at IS NULL) THEN
  RAISE EXCEPTION 'workflow decision requires attribution';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS agent_workflow_step_receipt ON agent_workflow_steps;
CREATE TRIGGER agent_workflow_step_receipt BEFORE UPDATE ON agent_workflow_steps FOR EACH ROW EXECUTE FUNCTION guard_agent_workflow_step_receipt();

CREATE INDEX IF NOT EXISTS agent_workflow_events_run ON agent_workflow_events(run_id,id);
CREATE INDEX IF NOT EXISTS agent_workflow_events_definition ON agent_workflow_events(workflow_id);
