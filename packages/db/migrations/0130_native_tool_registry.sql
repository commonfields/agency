-- Native provider credentials are shared only through an explicit same-account
-- business grant. Ciphertexts and grants never appear in agent-visible tools.
CREATE UNIQUE INDEX IF NOT EXISTS businesses_account_id_id ON businesses(account_id,id);
CREATE TABLE IF NOT EXISTS shared_research_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
  credential_ciphertext TEXT,
  credential_hint TEXT NOT NULL CHECK(credential_hint ~ '^[A-Za-z0-9_-]{0,4}$'),
  status TEXT NOT NULL CHECK(status IN ('ACTIVE','REVOKED')),
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(account_id,label), UNIQUE(account_id,id,provider),
  CHECK((status='ACTIVE')=(credential_ciphertext IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS research_credential_grants (
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  provider TEXT NOT NULL,
  credential_id UUID NOT NULL,
  granted_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(business_id,provider),
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,credential_id,provider) REFERENCES shared_research_credentials(account_id,id,provider) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS native_registered_tools (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
  description TEXT NOT NULL CHECK(length(description) BETWEEN 5 AND 800),
  manifest JSONB NOT NULL CHECK(jsonb_typeof(manifest)='object'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','REVOKED')),
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(business_id,name),
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS native_tool_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  business_id UUID REFERENCES businesses(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('CREDENTIAL_SAVED','CREDENTIAL_REVOKED','GRANTED','UNLINKED','TOOL_REGISTERED','TOOL_REVOKED')),
  resource_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS native_tool_events_account ON native_tool_events(account_id,created_at);
