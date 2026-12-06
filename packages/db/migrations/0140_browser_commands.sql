-- The API owns browser processes. Separate agent workers communicate through
-- a bounded queue; an interrupted browser action is never replayed.
CREATE TABLE IF NOT EXISTS browser_host (
 id INTEGER PRIMARY KEY CHECK(id=1),
 owner UUID NOT NULL,
 lease_until TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS browser_commands (
 id UUID PRIMARY KEY,
 account_id UUID NOT NULL,
 user_id UUID NOT NULL,
 business_id UUID NOT NULL,
 request_hash TEXT NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 payload_ciphertext TEXT NOT NULL,
 replay_sensitive BOOLEAN NOT NULL DEFAULT true,
 result_ciphertext TEXT NULL,
 status TEXT NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','RUNNING','DONE','FAILED','INTERRUPTED','CANCELLED','EXPIRED')),
 host_id UUID NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 start_before TIMESTAMPTZ NOT NULL DEFAULT now()+interval '10 seconds',
 finished_at TIMESTAMPTZ NULL,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS browser_commands_pending ON browser_commands(created_at) WHERE status='QUEUED';
CREATE INDEX IF NOT EXISTS browser_commands_owner ON browser_commands(account_id,user_id,created_at);
-- Small permanent receipts prevent a late retry from repeating an input after
-- its encrypted body and result have been garbage-collected.
CREATE TABLE IF NOT EXISTS browser_command_receipts (
 id UUID PRIMARY KEY,
 account_id UUID NOT NULL,
 user_id UUID NOT NULL,
 business_id UUID NOT NULL,
 request_hash TEXT NOT NULL,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS browser_actions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id UUID NOT NULL,
 user_id UUID NOT NULL,
 business_id UUID NOT NULL,
 request_hash TEXT NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 payload_ciphertext TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','QUEUED','RUNNING','DONE','FAILED','UNKNOWN','STALE','DISMISSED','EXPIRED')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '10 minutes',
 decided_at TIMESTAMPTZ NULL,
 finished_at TIMESTAMPTZ NULL,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS browser_actions_pending ON browser_actions(account_id,user_id,business_id,request_hash) WHERE status='PENDING';
CREATE OR REPLACE FUNCTION browser_request_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='browser_commands' THEN
  IF OLD.replay_sensitive IS DISTINCT FROM NEW.replay_sensitive THEN
   RAISE EXCEPTION 'browser replay classification is immutable';
  END IF;
 END IF;
 IF ROW(OLD.account_id,OLD.user_id,OLD.business_id,OLD.request_hash,OLD.payload_ciphertext)
   IS DISTINCT FROM ROW(NEW.account_id,NEW.user_id,NEW.business_id,NEW.request_hash,NEW.payload_ciphertext) THEN
  RAISE EXCEPTION 'browser request scope and payload are immutable';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS browser_command_immutable ON browser_commands;
CREATE TRIGGER browser_command_immutable BEFORE UPDATE ON browser_commands FOR EACH ROW EXECUTE FUNCTION browser_request_immutable();
DROP TRIGGER IF EXISTS browser_action_immutable ON browser_actions;
CREATE TRIGGER browser_action_immutable BEFORE UPDATE ON browser_actions FOR EACH ROW EXECUTE FUNCTION browser_request_immutable();
CREATE TABLE IF NOT EXISTS agent_browser_recordings (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id UUID NOT NULL,
 user_id UUID NOT NULL,
 business_id UUID NOT NULL,
 size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 33554432),
 duration_ms INTEGER NOT NULL CHECK(duration_ms BETWEEN 0 AND 180000),
 bytes BYTEA NOT NULL CHECK(octet_length(bytes)=size_bytes),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '24 hours',
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS browser_recordings_expiry ON agent_browser_recordings(expires_at);
