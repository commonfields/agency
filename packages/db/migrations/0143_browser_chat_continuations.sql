-- Explicit human requests to resume a chat after its reviewed browser attempt.
-- Waiting intents are separate from the chat queue: older workers cannot start
-- them before the browser finishes during a rolling deployment.
CREATE TABLE IF NOT EXISTS browser_chat_continuations (
 id UUID PRIMARY KEY REFERENCES browser_actions(id) ON DELETE CASCADE,
 account_id UUID NOT NULL,
 user_id UUID NOT NULL,
 business_id UUID NOT NULL,
 conversation_id UUID NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
 source_request_id UUID NOT NULL REFERENCES agent_request_jobs(request_id) ON DELETE CASCADE,
 request_hash TEXT NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 status TEXT NOT NULL DEFAULT 'WAITING' CHECK(status IN ('WAITING','QUEUED','CANCELLED','SKIPPED')),
 reason TEXT NULL CHECK(reason IN ('SOURCE_UNAVAILABLE','EXPIRED','REQUEST_UNREADABLE')),
 queued_message_id UUID NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '1 hour',
 checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 finished_at TIMESTAMPTZ NULL,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE,
 CHECK((status='QUEUED')=(queued_message_id IS NOT NULL)),
 CHECK((status='WAITING')=(finished_at IS NULL))
);
CREATE INDEX IF NOT EXISTS browser_chat_continuations_waiting ON browser_chat_continuations(checked_at,created_at) WHERE status='WAITING';
CREATE OR REPLACE FUNCTION bind_browser_chat_continuation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NOT EXISTS (
  SELECT 1 FROM browser_actions a JOIN agent_request_jobs j ON j.request_id=NEW.source_request_id
   JOIN agent_conversations c ON c.id=j.conversation_id
  WHERE a.id=NEW.id AND a.account_id=NEW.account_id AND a.user_id=NEW.user_id AND a.business_id=NEW.business_id
   AND a.request_hash=NEW.request_hash AND j.account_id=NEW.account_id AND j.user_id=NEW.user_id AND j.business_id=NEW.business_id
   AND j.conversation_id=NEW.conversation_id AND j.continuation_policy='AUTO'
   AND c.account_id=NEW.account_id AND c.user_id=NEW.user_id AND c.business_id=NEW.business_id AND c.depth=0
 ) THEN RAISE EXCEPTION 'browser continuation is outside its source chat'; END IF;
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.id,NEW.account_id,NEW.user_id,NEW.business_id,NEW.conversation_id,NEW.source_request_id,NEW.request_hash,NEW.created_at,NEW.expires_at)
   IS DISTINCT FROM ROW(OLD.id,OLD.account_id,OLD.user_id,OLD.business_id,OLD.conversation_id,OLD.source_request_id,OLD.request_hash,OLD.created_at,OLD.expires_at) THEN
   RAISE EXCEPTION 'browser continuation binding is immutable';
  END IF;
  IF OLD.status<>'WAITING' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'finished browser continuations cannot replay'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS browser_chat_continuation_binding ON browser_chat_continuations;
CREATE TRIGGER browser_chat_continuation_binding BEFORE INSERT OR UPDATE ON browser_chat_continuations FOR EACH ROW EXECUTE FUNCTION bind_browser_chat_continuation();
