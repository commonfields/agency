-- Business memory that stays true over time:
--
--   horizon        LASTING facts (preferences, decisions, how the business
--                  works) or CURRENT activity, which expires unless renewed.
--   supersedes_id  this note replaces an earlier one ("updates"): the earlier
--                  note leaves the brief (superseded_at) but stays on record.
--   extends_id     this note adds detail to an earlier one, which stays valid.
--   search         words of the note, for recall_memory.
--
-- A note is active while it is not forgotten, not superseded and not expired.
-- Notes are still never edited or deleted.
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS horizon TEXT NOT NULL DEFAULT 'LASTING';
ALTER TABLE business_memories DROP CONSTRAINT IF EXISTS business_memories_horizon_check;
ALTER TABLE business_memories ADD CONSTRAINT business_memories_horizon_check CHECK (horizon IN ('LASTING', 'CURRENT'));
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL;
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS supersedes_id UUID NULL REFERENCES business_memories(id);
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ NULL;
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS extends_id UUID NULL REFERENCES business_memories(id);
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS search tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED;
CREATE INDEX IF NOT EXISTS business_memories_search ON business_memories USING gin (search);

-- Notes OpenRecord drew from a conversation by itself.
ALTER TABLE business_memories DROP CONSTRAINT IF EXISTS business_memories_origin_check;
ALTER TABLE business_memories ADD CONSTRAINT business_memories_origin_check
  CHECK (origin IS NULL OR origin IN ('INSIDER_ANSWER', 'OUTCOME_NOTE', 'CAMPAIGN_REVIEW', 'EXTRACTED'));
