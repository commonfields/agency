-- Messages a person queues behind the turn under way, kept on the server so
-- they survive the app quitting and show on every device. When a turn
-- completes, the worker starts the first one as the chat's next request.
--
--   sort      the order; reordering rewrites it, the lowest goes first.
--   payload   the message as it will be sent: {message, selection?, style?}.
--
-- agent_conversations.queue_held_at: the person stopped the turn (or it
-- failed), so the queue waits for them to resume it instead of running on.
CREATE TABLE IF NOT EXISTS agent_queued_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL,
  user_id UUID NOT NULL,
  conversation_id UUID NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  sort DOUBLE PRECISION NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, user_id) REFERENCES account_users(account_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_queued_messages_conversation ON agent_queued_messages(conversation_id, sort);

ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS queue_held_at TIMESTAMPTZ NULL;
