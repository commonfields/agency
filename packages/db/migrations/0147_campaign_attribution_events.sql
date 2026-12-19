-- First-party 1-line attribution script events: captures UTM-tagged visits and
-- form/checkout conversions without requiring GA4 or custom engineering plumbing.
CREATE TABLE IF NOT EXISTS campaign_attribution_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  campaign_tag TEXT NOT NULL CHECK (length(campaign_tag) BETWEEN 1 AND 80),
  event_kind TEXT NOT NULL CHECK (event_kind IN ('PAGE_VIEW', 'CONVERSION')),
  utm_source TEXT NOT NULL DEFAULT '' CHECK (length(utm_source) <= 100),
  utm_medium TEXT NOT NULL DEFAULT '' CHECK (length(utm_medium) <= 100),
  utm_content TEXT NOT NULL DEFAULT '' CHECK (length(utm_content) <= 120),
  page_url TEXT NOT NULL DEFAULT '' CHECK (length(page_url) <= 2000),
  visitor_hash TEXT NOT NULL CHECK (length(visitor_hash) BETWEEN 8 AND 64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campaign_attribution_events_lookup
  ON campaign_attribution_events(business_id, campaign_tag, created_at DESC);
