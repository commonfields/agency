CREATE TABLE IF NOT EXISTS prospect_lists (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_id UUID NOT NULL REFERENCES businesses(id),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120), created_by UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(business_id,id), UNIQUE(business_id,name)
);
CREATE TABLE IF NOT EXISTS prospects (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_id UUID NOT NULL REFERENCES businesses(id), list_id UUID NOT NULL,
 identity_key TEXT NOT NULL, name TEXT NOT NULL, website TEXT, phone TEXT, address TEXT, rating NUMERIC, review_count INT,
 observation_id UUID NOT NULL REFERENCES research_observations(id), observed_at TIMESTAMPTZ NOT NULL,
 email TEXT, contact_state TEXT NOT NULL DEFAULT 'RESEARCH_ONLY' CHECK(contact_state IN ('RESEARCH_ONLY','OPTED_IN','SUPPRESSED')),
 consent_note TEXT, consent_by UUID REFERENCES users(id), contact_revision INT NOT NULL DEFAULT 1,
 stage TEXT NOT NULL DEFAULT 'NEW' CHECK(stage IN ('NEW','RESEARCHING','READY','CONTACTED','REPLIED','WON','LOST')),
 notes TEXT NOT NULL DEFAULT '', revision INT NOT NULL DEFAULT 1, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(business_id,id), UNIQUE(list_id,identity_key), FOREIGN KEY(business_id,list_id) REFERENCES prospect_lists(business_id,id),
 CHECK(contact_state <> 'OPTED_IN' OR (email IS NOT NULL AND consent_by IS NOT NULL AND length(consent_note)>0))
);
CREATE TABLE IF NOT EXISTS prospect_evidence (
 prospect_id UUID NOT NULL REFERENCES prospects(id), observation_id UUID NOT NULL REFERENCES research_observations(id),
 snapshot JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(prospect_id,observation_id)
);
CREATE TABLE IF NOT EXISTS prospect_monitors (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_id UUID NOT NULL REFERENCES businesses(id), list_id UUID NOT NULL,
 query TEXT NOT NULL CHECK(length(query) BETWEEN 1 AND 300), enabled BOOLEAN NOT NULL DEFAULT false,
 created_by UUID NOT NULL REFERENCES users(id), enabled_by UUID REFERENCES users(id),
 next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_status TEXT NOT NULL DEFAULT 'NEVER_RUN', last_error TEXT,
 last_observation_id UUID REFERENCES research_observations(id), running_since TIMESTAMPTZ, revision INT NOT NULL DEFAULT 1,
 UNIQUE(business_id,id), UNIQUE(list_id,query), FOREIGN KEY(business_id,list_id) REFERENCES prospect_lists(business_id,id),
 CHECK(NOT enabled OR enabled_by IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS prospect_monitor_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), monitor_id UUID NOT NULL REFERENCES prospect_monitors(id),
 status TEXT NOT NULL CHECK(status IN ('RUNNING','OBSERVED','NO_DATA','FAILED','INTERRUPTED')),
 observation_id UUID REFERENCES research_observations(id), imported INT NOT NULL DEFAULT 0,
 started_at TIMESTAMPTZ NOT NULL DEFAULT now(), finished_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS outreach_settings (
 business_id UUID PRIMARY KEY REFERENCES businesses(id), sender TEXT NOT NULL, postal_address TEXT NOT NULL,
 revision INT NOT NULL DEFAULT 1, updated_by UUID NOT NULL REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outreach_suppressions (
 business_id UUID NOT NULL REFERENCES businesses(id), email TEXT NOT NULL, reason TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(business_id,email)
);
CREATE TABLE IF NOT EXISTS outreach_messages (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_id UUID NOT NULL REFERENCES businesses(id), prospect_id UUID NOT NULL,
 recipient TEXT NOT NULL, sender TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
 contact_revision INT NOT NULL, sender_revision INT NOT NULL, request_key TEXT NOT NULL,
 unsubscribe_digest TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','SENDING','ACCEPTED','DELIVERED','BOUNCED','COMPLAINED','FAILED','UNKNOWN','CANCELLED')),
 prepared_by UUID NOT NULL REFERENCES users(id), approved_by UUID REFERENCES users(id), approved_at TIMESTAMPTZ,
 attempted_at TIMESTAMPTZ, provider_id TEXT, failure TEXT, last_checked_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(business_id,id), UNIQUE(business_id,request_key),
 FOREIGN KEY(business_id,prospect_id) REFERENCES prospects(business_id,id),
 CHECK(status IN ('DRAFT','CANCELLED') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE OR REPLACE FUNCTION outreach_values_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.business_id,NEW.prospect_id,NEW.recipient,NEW.sender,NEW.subject,NEW.body,NEW.contact_revision,NEW.sender_revision,NEW.unsubscribe_digest,NEW.request_key)
 IS DISTINCT FROM (OLD.business_id,OLD.prospect_id,OLD.recipient,OLD.sender,OLD.subject,OLD.body,OLD.contact_revision,OLD.sender_revision,OLD.unsubscribe_digest,OLD.request_key) THEN
 RAISE EXCEPTION 'outreach message values are immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS outreach_values_immutable ON outreach_messages;
CREATE TRIGGER outreach_values_immutable BEFORE UPDATE ON outreach_messages FOR EACH ROW EXECUTE FUNCTION outreach_values_immutable();
CREATE INDEX IF NOT EXISTS prospect_monitors_due ON prospect_monitors(next_run_at) WHERE enabled;
CREATE INDEX IF NOT EXISTS outreach_pending ON outreach_messages(created_at) WHERE status='APPROVED';

CREATE TABLE IF NOT EXISTS prospect_signals (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), prospect_id UUID NOT NULL REFERENCES prospects(id),
 observation_id UUID NOT NULL REFERENCES research_observations(id), kind TEXT NOT NULL CHECK(kind IN ('NO_LISTED_WEBSITE','LOW_RATING','FEW_REVIEWS','RATING_DROPPED')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(prospect_id,observation_id,kind)
);
