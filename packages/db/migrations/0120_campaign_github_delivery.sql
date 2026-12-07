-- Campaign WEBSITE deliverable linked to a connected GitHub execution operation
-- (WordPress links stay on marketing_campaign_deliveries).

CREATE TABLE IF NOT EXISTS marketing_campaign_github_deliveries (
  business_id UUID NOT NULL,
  run_id UUID NOT NULL,
  task_id UUID NOT NULL,
  github_operation_id UUID NOT NULL REFERENCES growth_execution_operations(id),
  linked_by_user_id UUID NOT NULL REFERENCES users(id),
  prepared_patch_sha256 TEXT NOT NULL CHECK (prepared_patch_sha256 ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, task_id),
  UNIQUE (github_operation_id),
  FOREIGN KEY (business_id, run_id) REFERENCES marketing_campaign_runs(business_id, id)
);

CREATE INDEX IF NOT EXISTS marketing_campaign_github_deliveries_business
  ON marketing_campaign_github_deliveries(business_id, run_id);

DROP TRIGGER IF EXISTS marketing_campaign_github_delivery_append ON marketing_campaign_github_deliveries;
CREATE TRIGGER marketing_campaign_github_delivery_append
  BEFORE UPDATE OR DELETE ON marketing_campaign_github_deliveries
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
