-- Personal chat organization never changes message history or execution state.
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ;
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS read_through_revision INTEGER CHECK(read_through_revision>=0);
UPDATE agent_conversations SET read_through_revision=revision WHERE read_through_revision IS NULL;
ALTER TABLE agent_conversations ALTER COLUMN read_through_revision SET DEFAULT 0;
ALTER TABLE agent_conversations ALTER COLUMN read_through_revision SET NOT NULL;
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS manually_unread BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS organization_revision INTEGER NOT NULL DEFAULT 0 CHECK(organization_revision>=0);
CREATE INDEX IF NOT EXISTS agent_conversations_snoozed ON agent_conversations(account_id,user_id,snoozed_until) WHERE snoozed_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS chat_list_preferences (
 account_id UUID NOT NULL, user_id UUID NOT NULL,
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 order_initialized BOOLEAN NOT NULL DEFAULT false,
 ordered_ids UUID[] NOT NULL DEFAULT '{}' CHECK(cardinality(ordered_ids)<=500),
 CHECK(order_initialized OR cardinality(ordered_ids)=0),
 snooze_presets INTEGER[] NOT NULL DEFAULT '{60,1440,10080}' CHECK(cardinality(snooze_presets) BETWEEN 1 AND 4 AND 5<=ALL(snooze_presets) AND 43200>=ALL(snooze_presets)),
 PRIMARY KEY(account_id,user_id),
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS chat_saved_views (
 id UUID PRIMARY KEY,
 account_id UUID NOT NULL, user_id UUID NOT NULL,
 name TEXT NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
 filter_status TEXT NOT NULL CHECK(filter_status IN ('ACTIVE','UNREAD','SNOOZED','ALL')),
 business_id UUID NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_saved_views_name ON chat_saved_views(account_id,user_id,lower(name));
