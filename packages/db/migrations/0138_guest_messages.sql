-- A message a guest sends from a shared chat link. It waits for the chat's
-- owner: Send runs it as a normal turn in the chat's own permission mode,
-- Dismiss drops it. Ending the link drops anything still waiting.
CREATE TABLE IF NOT EXISTS agent_guest_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  share_id UUID NOT NULL REFERENCES agent_chat_shares(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL,
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 1 AND 60),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENT','DISMISSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at TIMESTAMPTZ,
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_guest_messages_waiting ON agent_guest_messages(conversation_id, created_at) WHERE status='PENDING';
