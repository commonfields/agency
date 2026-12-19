-- Operator-imported direct APIs are private to one account and one immutable host.
CREATE TABLE IF NOT EXISTS native_provider_specs (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider ~ '^custom_[a-z0-9_]{2,30}$'),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
  origin TEXT NOT NULL,
  spec JSONB NOT NULL CHECK(jsonb_typeof(spec)='object'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,provider)
);
CREATE TABLE IF NOT EXISTS native_api_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  provider TEXT NOT NULL,
  provider_revision INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  request JSONB NOT NULL,
  request_hash TEXT NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
  credential_hash TEXT NOT NULL CHECK(credential_hash ~ '^[0-9a-f]{64}$'),
  status TEXT NOT NULL DEFAULT 'PREPARED' CHECK(status IN ('PREPARED','RUNNING','SUCCEEDED','FAILED','AMBIGUOUS','CANCELLED')),
  result JSONB,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  approved_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '1 hour',
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,provider) REFERENCES native_provider_specs(account_id,provider)
);
CREATE INDEX IF NOT EXISTS native_api_actions_business ON native_api_actions(account_id,business_id,created_at DESC);
