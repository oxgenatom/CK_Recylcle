CREATE TABLE system_mail_settings (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 host text NOT NULL CHECK(host='smtp.gmail.com'),
 port integer NOT NULL,
 encryption text NOT NULL CHECK(encryption IN('tls','starttls')),
 username text NOT NULL,
 display_name text NOT NULL,
 from_email text NOT NULL,
 password_ciphertext text NOT NULL,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 updated_by text NOT NULL REFERENCES profiles(identity),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((port=465 AND encryption='tls') OR (port=587 AND encryption='starttls')),
 CHECK(from_email=username)
);
CREATE TABLE system_mail_audit (
 id bigserial PRIMARY KEY,
 actor text NOT NULL REFERENCES profiles(identity),
 action text NOT NULL CHECK(action IN('saved','test_accepted','test_failed')),
 detail jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE system_mail_test_limits (
 identity text PRIMARY KEY REFERENCES profiles(identity),
 window_start timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 1
);
