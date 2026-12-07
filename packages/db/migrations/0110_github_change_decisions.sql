-- A prepared code-repository change is decided in the Inbox like a WordPress or
-- Webflow change, so the person's verdict and reason are kept for it too.
-- The runner replays older migrations. Preserve any later widened kind set.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='decision_feedback'::regclass
   AND conname='decision_feedback_kind_check' AND pg_get_constraintdef(oid) LIKE '%GITHUB_CHANGE%') THEN RETURN; END IF;
ALTER TABLE decision_feedback DROP CONSTRAINT IF EXISTS decision_feedback_kind_check;
ALTER TABLE decision_feedback ADD CONSTRAINT decision_feedback_kind_check CHECK (kind IN
  ('CAMPAIGN_PUBLICATION', 'CAMPAIGN_REVIEW', 'MARKETING_STRATEGY', 'AGENT_PROPOSAL', 'AGENT_DRAFT', 'GROWTH_OPPORTUNITY', 'WORDPRESS_CHANGE', 'WEBFLOW_CHANGE', 'GITHUB_CHANGE', 'ACCOUNT_ACTION'));

END $$;
