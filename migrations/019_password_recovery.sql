CREATE TABLE password_reset_tokens (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 identity text NOT NULL REFERENCES password_accounts(identity),
 email text NOT NULL,
 session_version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
 used_at timestamptz,
 CHECK(expires_at>created_at)
);
CREATE INDEX password_reset_tokens_identity ON password_reset_tokens(identity);
CREATE INDEX password_reset_tokens_expiry ON password_reset_tokens(expires_at);
CREATE TABLE password_reset_limits (
 key text PRIMARY KEY CHECK(key ~ '^[a-f0-9]{64}$'),
 window_start timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 1 CHECK(attempts>0)
);
