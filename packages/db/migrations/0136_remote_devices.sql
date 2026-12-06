CREATE TABLE IF NOT EXISTS device_invitations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_sha256 TEXT NOT NULL UNIQUE CHECK(token_sha256 ~ '^[0-9a-f]{64}$'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '5 minutes',
 redeemed_at TIMESTAMPTZ NULL,
 revoked_at TIMESTAMPTZ NULL,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS account_devices (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_id UUID UNIQUE REFERENCES sessions(id) ON DELETE SET NULL,
 invitation_id UUID NOT NULL UNIQUE REFERENCES device_invitations(id) ON DELETE CASCADE,
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 revoked_at TIMESTAMPTZ NULL,
 FOREIGN KEY(account_id,user_id) REFERENCES account_users(account_id,user_id) ON DELETE CASCADE
);

-- Removing a paired device (including membership/invitation cascades) must
-- remove its login too, so rejoining an account cannot revive the old device.
CREATE OR REPLACE FUNCTION revoke_removed_device_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM sessions WHERE id=OLD.session_id;
 RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS account_device_deleted ON account_devices;
CREATE TRIGGER account_device_deleted AFTER DELETE ON account_devices FOR EACH ROW EXECUTE FUNCTION revoke_removed_device_session();
