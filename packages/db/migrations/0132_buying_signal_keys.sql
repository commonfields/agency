-- Buying signals a business has already been shown, per named signal list, so
-- a later run reports only what is new. A key names a person or company, the
-- kind of signal and its source; it holds no contact details.
CREATE TABLE IF NOT EXISTS buying_signal_keys (
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  list_name TEXT NOT NULL CHECK(length(list_name) BETWEEN 2 AND 80),
  key TEXT NOT NULL CHECK(length(key) BETWEEN 3 AND 600),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(business_id,list_name,key),
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS buying_signal_keys_list ON buying_signal_keys(business_id,list_name,first_seen_at DESC);
