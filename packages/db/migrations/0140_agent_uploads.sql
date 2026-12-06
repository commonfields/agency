-- Images and PDFs a person attaches to a chat message. Uploaded before the
-- message is sent; the message keeps only a reference. A PDF's text is read
-- once at upload so every model can use it; the original bytes are sent to
-- models that read images or PDFs themselves. Private to the uploader.
CREATE TABLE IF NOT EXISTS agent_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL,
  business_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
  mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp','image/gif','application/pdf')),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 20971520),
  sha256 TEXT NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  bytes BYTEA NOT NULL,
  text TEXT,
  pages INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days',
  FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_uploads_owner ON agent_uploads(user_id, created_at DESC);
