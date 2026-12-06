ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS permission_mode TEXT NOT NULL DEFAULT 'ASSISTED' CHECK(permission_mode IN ('READ_ONLY','ASSISTED'));
CREATE TABLE IF NOT EXISTS agent_permission_changes (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 conversation_id UUID NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id),
 previous_mode TEXT NOT NULL,
 mode TEXT NOT NULL,
 changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS initial_request TEXT NULL CHECK(length(initial_request)<=4000);
