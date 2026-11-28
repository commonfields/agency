-- A content calendar: an account action (a LinkedIn post, a review reply, an
-- ad change) can be planned for a time. Approving it before that time makes
-- it SCHEDULED: its publish job waits until then (agent_work_jobs.available_at)
-- and runs exactly as an immediate one does, reading before it writes and
-- reading back after. A scheduled action can be moved or cancelled until it
-- runs. Times are stored in UTC; the apps show them in the person's own zone.
--
-- Additive and replay-safe: 0077 keeps this wider status check when replayed.
ALTER TABLE account_actions ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ NULL;
ALTER TABLE account_actions DROP CONSTRAINT IF EXISTS account_actions_status_check;
ALTER TABLE account_actions ADD CONSTRAINT account_actions_status_check
  CHECK (status IN ('PROPOSED', 'SCHEDULED', 'EXECUTING', 'DONE', 'REJECTED', 'FAILED', 'UNDOING', 'UNDONE'));
ALTER TABLE account_actions DROP CONSTRAINT IF EXISTS account_actions_scheduled_check;
ALTER TABLE account_actions ADD CONSTRAINT account_actions_scheduled_check CHECK (status <> 'SCHEDULED' OR scheduled_for IS NOT NULL);
CREATE INDEX IF NOT EXISTS account_actions_calendar ON account_actions(business_id, scheduled_for) WHERE scheduled_for IS NOT NULL;
