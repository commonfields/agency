-- Connections stay read-only unless a person opts into exact reviewed actions.
ALTER TABLE mcp_connections ADD COLUMN IF NOT EXISTS reviewed_actions BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE mcp_connections ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0);
CREATE OR REPLACE FUNCTION version_mcp_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.id IS DISTINCT FROM OLD.id THEN
  RAISE EXCEPTION 'MCP connection ownership is immutable';
 END IF;
 IF NEW.url IS DISTINCT FROM OLD.url OR NEW.auth_kind IS DISTINCT FROM OLD.auth_kind
 OR NEW.credential_ciphertext IS DISTINCT FROM OLD.credential_ciphertext OR NEW.status IS DISTINCT FROM OLD.status
 OR NEW.reviewed_actions IS DISTINCT FROM OLD.reviewed_actions THEN NEW.revision=OLD.revision+1;
 ELSE NEW.revision=OLD.revision; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mcp_connection_version ON mcp_connections;
CREATE TRIGGER mcp_connection_version BEFORE UPDATE ON mcp_connections FOR EACH ROW EXECUTE FUNCTION version_mcp_connection();
CREATE UNIQUE INDEX IF NOT EXISTS mcp_connection_scope ON mcp_connections(id,account_id,business_id);
CREATE TABLE IF NOT EXISTS mcp_reviewed_actions (
 id UUID PRIMARY KEY,
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 business_id UUID NOT NULL,
 connection_id UUID NOT NULL,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 client_request_id UUID NOT NULL,
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
 payload_ciphertext TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'PREPARED' CHECK(status IN ('PREPARED','RUNNING','SUCCEEDED','AMBIGUOUS','FAILED','CANCELLED','EXPIRED')),
 result_ciphertext TEXT NULL,
 approved_at TIMESTAMPTZ NULL,
 attempted_at TIMESTAMPTZ NULL,
 finished_at TIMESTAMPTZ NULL,
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '15 minutes',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(account_id,user_id,business_id,client_request_id),
 FOREIGN KEY(connection_id,account_id,business_id) REFERENCES mcp_connections(id,account_id,business_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mcp_reviewed_actions_owner ON mcp_reviewed_actions(account_id,user_id,business_id,created_at DESC);
CREATE OR REPLACE FUNCTION guard_mcp_reviewed_action() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
 OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
 OR NEW.connection_revision IS DISTINCT FROM OLD.connection_revision OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id
 OR NEW.request_hash IS DISTINCT FROM OLD.request_hash OR NEW.payload_ciphertext IS DISTINCT FROM OLD.payload_ciphertext
 OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
  RAISE EXCEPTION 'reviewed MCP action scope and request are immutable';
 END IF;
 IF OLD.approved_at IS NOT NULL AND NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN RAISE EXCEPTION 'MCP approval attribution is immutable'; END IF;
 IF OLD.attempted_at IS NOT NULL AND NEW.attempted_at IS DISTINCT FROM OLD.attempted_at THEN RAISE EXCEPTION 'MCP attempt time is immutable'; END IF;
 IF OLD.finished_at IS NOT NULL AND NEW.finished_at IS DISTINCT FROM OLD.finished_at THEN RAISE EXCEPTION 'MCP finish time is immutable'; END IF;
 IF OLD.status='AMBIGUOUS' AND NEW.status='AMBIGUOUS' AND OLD.result_ciphertext IS NULL AND NEW.result_ciphertext IS NOT NULL
 AND NEW.finished_at IS NOT DISTINCT FROM OLD.finished_at AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at
 AND NEW.attempted_at IS NOT DISTINCT FROM OLD.attempted_at THEN RETURN NEW; END IF;
 IF OLD.status NOT IN ('PREPARED','RUNNING') AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'finished MCP actions cannot replay';
 END IF;
 IF OLD.status='RUNNING' AND NEW.status='PREPARED' THEN RAISE EXCEPTION 'started MCP actions cannot replay'; END IF;
 IF NEW.status='SUCCEEDED' AND (NEW.approved_at IS NULL OR NEW.attempted_at IS NULL) THEN RAISE EXCEPTION 'MCP acknowledgement requires an approved attempt'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mcp_reviewed_action_binding ON mcp_reviewed_actions;
CREATE TRIGGER mcp_reviewed_action_binding BEFORE UPDATE ON mcp_reviewed_actions FOR EACH ROW EXECUTE FUNCTION guard_mcp_reviewed_action();
