-- Named Linear/Atlassian connections use the same scoped MCP client, with
-- their documented Bearer or Basic credential format. No credential is public.
ALTER TABLE mcp_connections ADD COLUMN IF NOT EXISTS auth_kind TEXT NOT NULL DEFAULT 'BEARER' CHECK(auth_kind IN ('BEARER','BASIC'));
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='mcp_connections'::regclass AND conname='mcp_business_account') THEN
 ALTER TABLE mcp_connections ADD CONSTRAINT mcp_business_account FOREIGN KEY(account_id,business_id) REFERENCES businesses(account_id,id) ON DELETE CASCADE;

 END IF;
END $$;
