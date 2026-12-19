-- Insider knowledge: what only the business's own team knows about how its
-- work really goes (margins, sales cycle, who decides, why customers buy or
-- leave, what was tried). A model that has only read the public web answers
-- like an outsider; these tables put the team's knowledge in front of it.
--
-- 1. INSIDER memory notes. A note may also be written by OpenRecord itself
--    (origin): an answer the team gave to an insider question, or a lesson
--    drawn from a recorded outcome. Answers carry their question, so they may
--    be longer than an ordinary note.
ALTER TABLE business_memories DROP CONSTRAINT IF EXISTS business_memories_kind_check;
ALTER TABLE business_memories ADD CONSTRAINT business_memories_kind_check
  CHECK (kind IN ('PREFERENCE', 'DECISION', 'LESSON', 'AVOID', 'CONTEXT', 'INSIDER'));
ALTER TABLE business_memories DROP CONSTRAINT IF EXISTS business_memories_text_check;
ALTER TABLE business_memories ADD CONSTRAINT business_memories_text_check
  CHECK (length(trim(text)) BETWEEN 1 AND 1000);
ALTER TABLE business_memories ADD COLUMN IF NOT EXISTS origin TEXT NULL
  CHECK (origin IS NULL OR origin IN ('INSIDER_ANSWER', 'OUTCOME_NOTE', 'CAMPAIGN_REVIEW'));

-- 2. Questions the agent left for the team that only the team can answer.
-- An answer is saved as an INSIDER note and closes the question; the same
-- question is never open twice for one business.
CREATE TABLE IF NOT EXISTS business_insider_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  question TEXT NOT NULL CHECK (length(trim(question)) BETWEEN 3 AND 140),
  question_digest TEXT NOT NULL CHECK (question_digest ~ '^[a-f0-9]{64}$'),
  why TEXT NOT NULL DEFAULT '' CHECK (length(why) <= 200),
  assumed TEXT NOT NULL CHECK (length(assumed) <= 80),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ANSWERED', 'DISMISSED')),
  answer_memory_id UUID NULL REFERENCES business_memories(id),
  asked_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ NULL,
  CHECK ((status = 'OPEN') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS business_insider_questions_open ON business_insider_questions(business_id, question_digest) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS business_insider_questions_recent ON business_insider_questions(business_id, created_at DESC);

-- 3. Longer material the team shares: call and interview transcripts, sales
-- and support notes, internal documents. Stored whole and in searchable
-- passages; untrusted data like any other text the agent reads. A source is
-- removed, never edited.
CREATE TABLE IF NOT EXISTS business_insider_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('TRANSCRIPT', 'SALES_NOTES', 'SUPPORT', 'DOCUMENT', 'OTHER')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200000),
  text_digest TEXT NOT NULL CHECK (text_digest ~ '^[a-f0-9]{64}$'),
  source TEXT NOT NULL CHECK (source IN ('ASSISTANT', 'OPERATOR')),
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ NULL,
  removed_by_user_id UUID NULL REFERENCES users(id),
  CHECK ((removed_at IS NULL) = (removed_by_user_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS business_insider_sources_active_text ON business_insider_sources(business_id, text_digest) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS business_insider_sources_recent ON business_insider_sources(business_id, created_at DESC) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS business_insider_passages (
  source_id UUID NOT NULL REFERENCES business_insider_sources(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  position INT NOT NULL CHECK (position >= 0),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
  search tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED,
  PRIMARY KEY (source_id, position)
);
CREATE INDEX IF NOT EXISTS business_insider_passages_search ON business_insider_passages USING gin(search);
CREATE INDEX IF NOT EXISTS business_insider_passages_business ON business_insider_passages(business_id);
