CREATE TABLE payment_line_credentials (
 company_id text NOT NULL REFERENCES companies(id),
 mode text NOT NULL CHECK(mode IN ('mock','live')),
 environment text NOT NULL,
 access_token_ciphertext text,
 channel_secret_ciphertext text,
 app_base_url text,
 updated_by text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,mode,environment),
 CHECK(access_token_ciphertext IS NULL OR access_token_ciphertext LIKE 'v1.%'),
 CHECK(channel_secret_ciphertext IS NULL OR channel_secret_ciphertext LIKE 'v1.%')
);
