-- Built-in prospect research: businesses from open map data, their own
-- websites checked by OpenRecord, and the people those websites name.
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS category TEXT CHECK (category IS NULL OR length(category) <= 80);
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS city TEXT CHECK (city IS NULL OR length(city) <= 120);
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS socials JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS public_email TEXT CHECK (public_email IS NULL OR length(public_email) <= 254);
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS website_check JSONB;
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ;

ALTER TABLE prospect_signals DROP CONSTRAINT IF EXISTS prospect_signals_kind_check;
ALTER TABLE prospect_signals ADD CONSTRAINT prospect_signals_kind_check CHECK (kind IN (
  'NO_LISTED_WEBSITE', 'LOW_RATING', 'FEW_REVIEWS', 'RATING_DROPPED',
  'WEBSITE_BROKEN', 'NO_HTTPS', 'OUTDATED_WEBSITE', 'NO_ONLINE_BOOKING', 'NO_ONLINE_ORDERING',
  'NO_SOCIAL_LINKS', 'RUNS_ADS', 'EMAIL_FOUND'));
-- A website check is its own evidence, not a research observation.
ALTER TABLE prospect_signals ALTER COLUMN observation_id DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS prospect_signals_check_kind ON prospect_signals(prospect_id, kind) WHERE observation_id IS NULL;

CREATE TABLE IF NOT EXISTS prospect_people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_id UUID NOT NULL REFERENCES prospects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  role TEXT CHECK (role IS NULL OR length(role) <= 120),
  email TEXT CHECK (email IS NULL OR length(email) <= 254),
  linkedin TEXT CHECK (linkedin IS NULL OR length(linkedin) <= 300),
  source_url TEXT NOT NULL CHECK (length(source_url) <= 600),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (prospect_id, name)
);
