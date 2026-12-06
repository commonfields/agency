-- Posts and ads OpenRecord collected for one business, plus the watches that collect them.
CREATE TABLE IF NOT EXISTS creator_posts (
  business_id UUID NOT NULL REFERENCES businesses(id),
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,40}$'),
  platform TEXT NOT NULL CHECK (platform IN ('TikTok', 'Instagram')),
  source_url TEXT NOT NULL CHECK (source_url LIKE 'https://%'),
  account TEXT,
  brand TEXT,
  caption TEXT,
  opening_line TEXT,
  hook TEXT,
  style TEXT,
  topic TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('video', 'carousel')),
  views BIGINT,
  likes BIGINT,
  comments BIGINT,
  saves BIGINT,
  shares BIGINT,
  followers BIGINT,
  duration_sec INT,
  cover_url TEXT,
  published_at TIMESTAMPTZ,
  paid BOOLEAN,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, slug),
  UNIQUE (business_id, source_url)
);
CREATE INDEX IF NOT EXISTS creator_posts_business_collected ON creator_posts (business_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS creator_ads (
  business_id UUID NOT NULL REFERENCES businesses(id),
  network TEXT NOT NULL CHECK (network IN ('meta', 'google')),
  ad_id TEXT NOT NULL CHECK (length(ad_id) BETWEEN 1 AND 80),
  advertiser TEXT,
  source_url TEXT,
  body TEXT,
  image_url TEXT,
  creator TEXT,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, network, ad_id)
);

CREATE TABLE IF NOT EXISTS creator_watches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  kind TEXT NOT NULL CHECK (kind IN ('tiktok_account', 'instagram_account', 'tiktok_search', 'meta_page', 'google_domain')),
  target TEXT NOT NULL CHECK (length(target) BETWEEN 2 AND 120),
  enabled BOOLEAN NOT NULL DEFAULT false,
  created_by UUID NOT NULL REFERENCES users(id),
  enabled_by UUID REFERENCES users(id),
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_status TEXT NOT NULL DEFAULT 'NEVER_RUN',
  last_error TEXT,
  running_since TIMESTAMPTZ,
  revision INT NOT NULL DEFAULT 1,
  UNIQUE (business_id, id),
  UNIQUE (business_id, kind, target),
  CHECK (NOT enabled OR enabled_by IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS creator_watches_due ON creator_watches (next_run_at) WHERE enabled;
