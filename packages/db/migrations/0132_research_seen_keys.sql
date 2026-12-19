-- What a business has already been shown by a repeated research run (a named
-- buying-signal list, a topic it follows), so a later run reports only what is
-- new. A key names a person, company or post and its source; it holds no
-- contact details.
CREATE TABLE IF NOT EXISTS research_seen_keys (
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  scope TEXT NOT NULL CHECK(length(scope) BETWEEN 3 AND 120),
  key TEXT NOT NULL CHECK(length(key) BETWEEN 3 AND 600),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(business_id,scope,key),
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS research_seen_keys_scope ON research_seen_keys(business_id,scope,first_seen_at DESC);
