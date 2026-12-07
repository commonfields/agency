-- Distribution binds the exact approved LinkedIn copy to a campaign run.
CREATE TABLE IF NOT EXISTS marketing_campaign_social_deliveries (
  business_id UUID NOT NULL,
  run_id UUID NOT NULL,
  task_id UUID NOT NULL,
  website_task_id UUID NOT NULL,
  artifact_binding_id UUID NOT NULL REFERENCES campaign_artifact_bindings(id),
  account_action_id UUID NOT NULL UNIQUE REFERENCES account_actions(id),
  destination TEXT NOT NULL,
  tracked_url TEXT NOT NULL,
  linked_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(run_id, task_id),
  FOREIGN KEY(business_id, run_id) REFERENCES marketing_campaign_runs(business_id, id)
);
CREATE OR REPLACE FUNCTION campaign_live_destinations(b UUID, r UUID, t UUID)
RETURNS SETOF TEXT LANGUAGE sql STABLE AS $$
  SELECT w.published_link FROM marketing_campaign_deliveries d JOIN wordpress_changes w ON w.id=d.wordpress_change_id AND w.business_id=d.business_id
    WHERE d.business_id=b AND d.run_id=r AND d.task_id=t AND w.status='PUBLISHED' AND w.live_check->>'observed'='true'
  UNION
  SELECT o.live_url FROM marketing_campaign_github_deliveries d JOIN growth_execution_operations o ON o.id=d.github_operation_id AND o.business_id=d.business_id
    WHERE d.business_id=b AND d.run_id=r AND d.task_id=t AND growth_execution_state(o.id)='VERIFIED'
      AND (SELECT result FROM growth_execution_live_checks WHERE operation_id=o.id ORDER BY checked_at DESC,id DESC LIMIT 1)='CHANGE_OBSERVED'
  UNION
  SELECT p.destination FROM campaign_publications p JOIN campaign_artifact_bindings a ON a.id=p.binding_id
    JOIN marketing_campaign_runs run ON run.business_id=a.business_id AND run.campaign_id=a.campaign_id AND run.campaign_revision=a.campaign_revision
    WHERE p.business_id=b AND run.id=r AND a.task_id=t AND p.status='PUBLISHED'
$$;
CREATE OR REPLACE FUNCTION campaign_social_delivery_current(action UUID) RETURNS BOOLEAN LANGUAGE sql VOLATILE AS $$
  SELECT NOT EXISTS(SELECT 1 FROM marketing_campaign_social_deliveries WHERE account_action_id=action) OR EXISTS(
    SELECT 1 FROM marketing_campaign_social_deliveries d
    JOIN marketing_campaign_runs r ON r.id=d.run_id AND r.business_id=d.business_id
    JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.business_id=r.business_id
    JOIN campaign_artifact_bindings b ON b.id=d.artifact_binding_id AND b.business_id=d.business_id
    JOIN agent_artifacts a ON a.id=b.artifact_id AND a.business_id=b.business_id
    JOIN agent_artifact_versions v ON v.artifact_id=b.artifact_id AND v.version=b.artifact_version
    JOIN account_actions act ON act.id=d.account_action_id AND act.business_id=d.business_id
    WHERE act.id=action AND r.cancelled_at IS NULL AND c.revision=r.campaign_revision
      AND c.brief->>'status'<>'CLOSED' AND a.archived_at IS NULL AND a.version=b.artifact_version
      AND b.campaign_id=r.campaign_id AND b.campaign_revision=r.campaign_revision AND b.task_id=d.task_id
      AND a.kind='SOCIAL_POST' AND a.format='MARKDOWN' AND v.content_digest=b.content_digest
      AND act.provider='linkedin' AND act.kind='PUBLISH_POST' AND act.after_values->>'text'=btrim(v.content)
      AND act.objective_goal_id IS NOT DISTINCT FROM c.objective_goal_id
      AND position(d.tracked_url IN (act.after_values->>'text'))>0
      AND d.destination IN (SELECT campaign_live_destinations(d.business_id,d.run_id,d.website_task_id))
  )
$$;
CREATE OR REPLACE FUNCTION guard_campaign_social_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT record_member(NEW.business_id,NEW.linked_by_user_id) OR NOT EXISTS(
    SELECT 1 FROM account_actions a JOIN businesses b ON b.id=a.business_id
    JOIN marketing_campaign_runs r ON r.id=NEW.run_id AND r.business_id=NEW.business_id
    WHERE a.id=NEW.account_action_id AND a.business_id=NEW.business_id AND a.account_id=b.account_id
      AND a.status='PROPOSED' AND a.decided_at IS NULL AND a.created_at>=r.created_at
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(r.snapshot->'tasks') t WHERE t->>'id'=NEW.task_id::text AND t->>'channel'='SOCIAL')
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(r.snapshot->'tasks') t WHERE t->>'id'=NEW.website_task_id::text AND t->>'channel'='WEBSITE')
  ) OR NOT campaign_social_delivery_current(NEW.account_action_id) THEN
    RAISE EXCEPTION 'social delivery scope, revision, artifact or destination mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
-- AFTER insertion so the current-state predicate also checks the new relation.
DROP TRIGGER IF EXISTS campaign_social_delivery_guard ON marketing_campaign_social_deliveries;
CREATE TRIGGER campaign_social_delivery_guard AFTER INSERT ON marketing_campaign_social_deliveries FOR EACH ROW EXECUTE FUNCTION guard_campaign_social_delivery();
DROP TRIGGER IF EXISTS campaign_social_delivery_immutable ON marketing_campaign_social_deliveries;
CREATE TRIGGER campaign_social_delivery_immutable BEFORE UPDATE OR DELETE ON marketing_campaign_social_deliveries FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
CREATE OR REPLACE FUNCTION guard_campaign_social_action_values() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM marketing_campaign_social_deliveries WHERE account_action_id=OLD.id) AND
    (NEW.business_id,NEW.account_id,NEW.binding_id,NEW.kind,NEW.provider,NEW.target,NEW.before_values,NEW.after_values,NEW.objective_goal_id)
    IS DISTINCT FROM (OLD.business_id,OLD.account_id,OLD.binding_id,OLD.kind,OLD.provider,OLD.target,OLD.before_values,OLD.after_values,OLD.objective_goal_id) THEN
    RAISE EXCEPTION 'campaign distribution values are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS campaign_social_action_values ON account_actions;
CREATE TRIGGER campaign_social_action_values BEFORE UPDATE ON account_actions FOR EACH ROW EXECUTE FUNCTION guard_campaign_social_action_values();
