-- Campaign-bound Resend email distribution: binds exact EMAIL artifact revisions
-- and tracked UTM links to operator-approved outreach_messages for opted-in contacts.
CREATE TABLE IF NOT EXISTS marketing_campaign_email_deliveries (
  business_id UUID NOT NULL,
  run_id UUID NOT NULL,
  task_id UUID NOT NULL,
  website_task_id UUID NOT NULL,
  artifact_binding_id UUID NOT NULL REFERENCES campaign_artifact_bindings(id),
  outreach_message_id UUID NOT NULL UNIQUE REFERENCES outreach_messages(id),
  destination TEXT NOT NULL,
  tracked_url TEXT NOT NULL,
  linked_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, task_id, outreach_message_id),
  FOREIGN KEY (business_id, run_id) REFERENCES marketing_campaign_runs(business_id, id)
);

CREATE INDEX IF NOT EXISTS marketing_campaign_email_deliveries_business
  ON marketing_campaign_email_deliveries(business_id, run_id, task_id);

DROP TRIGGER IF EXISTS campaign_email_delivery_immutable ON marketing_campaign_email_deliveries;
CREATE TRIGGER campaign_email_delivery_immutable
  BEFORE UPDATE OR DELETE ON marketing_campaign_email_deliveries
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
