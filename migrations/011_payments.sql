CREATE TABLE payment_counters (
 company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL CHECK(mode IN ('mock','live')), environment text NOT NULL,
 last_number bigint NOT NULL CHECK(last_number>0), PRIMARY KEY(company_id,mode,environment)
);
CREATE TABLE payment_requests (
 id uuid PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL CHECK(mode IN ('mock','live')), environment text NOT NULL,
 payment_no text NOT NULL, recipient_name text NOT NULL, bank_name text NOT NULL, account_number text NOT NULL,
 amount numeric(18,2) NOT NULL CHECK(amount>0), currency text NOT NULL DEFAULT 'THB' CHECK(currency='THB'), description text NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending','returned','paid','cancelled')), version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), submitted_at timestamptz,
 reason text NOT NULL DEFAULT '', paid_by text, paid_at timestamptz, confirmed_at timestamptz, slip_attachment_id uuid,
 UNIQUE(company_id,mode,environment,payment_no), UNIQUE(id,company_id),
 CHECK(status<>'paid' OR (paid_by IS NOT NULL AND paid_at IS NOT NULL AND confirmed_at IS NOT NULL AND slip_attachment_id IS NOT NULL))
);
CREATE INDEX payment_list_scope ON payment_requests(company_id,mode,environment,status,created_at DESC);
CREATE INDEX payment_list_owner ON payment_requests(company_id,created_by,created_at DESC);
CREATE TABLE payment_attachments (
 id uuid PRIMARY KEY, payment_id uuid NOT NULL, company_id text NOT NULL, type text NOT NULL CHECK(type IN ('supporting','slip')),
 original_name text NOT NULL, mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png','application/pdf')),
 size integer NOT NULL CHECK(size>0 AND size<=4194304), sha256 text NOT NULL, content bytea NOT NULL,
 uploaded_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(payment_id,company_id) REFERENCES payment_requests(id,company_id),
 UNIQUE(id,payment_id,company_id), CHECK(octet_length(content)=size)
);
ALTER TABLE payment_requests ADD CONSTRAINT payment_slip_same_record FOREIGN KEY(slip_attachment_id,id,company_id) REFERENCES payment_attachments(id,payment_id,company_id);
CREATE TABLE payment_events (
 id bigserial PRIMARY KEY, payment_id uuid NOT NULL, company_id text NOT NULL, actor text NOT NULL, action text NOT NULL,
 version integer NOT NULL, detail jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(payment_id,company_id) REFERENCES payment_requests(id,company_id)
);
CREATE TABLE payment_idempotency (
 company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL, environment text NOT NULL, actor text NOT NULL, operation text NOT NULL,
 key text NOT NULL, request_hash text NOT NULL, response jsonb, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,mode,environment,actor,operation,key)
);
CREATE TABLE payment_line_settings (
 company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL, environment text NOT NULL, enabled boolean NOT NULL DEFAULT false,
 approved_group_id text, config_version integer NOT NULL DEFAULT 1, configured_by text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,mode,environment)
);
CREATE TABLE payment_line_groups (
 company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL, environment text NOT NULL, group_id text NOT NULL,
 last_event_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,mode,environment,group_id)
);
CREATE TABLE payment_line_webhook_events (event_id text PRIMARY KEY,received_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE payment_outbox (
 id uuid PRIMARY KEY, payment_id uuid NOT NULL, company_id text NOT NULL, mode text NOT NULL, environment text NOT NULL,
 payment_version integer NOT NULL, event_type text NOT NULL CHECK(event_type IN ('submitted','paid')),
 destination text, config_version integer NOT NULL DEFAULT 0, payload jsonb NOT NULL,
 retry_key uuid NOT NULL UNIQUE, state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','processing','sending','retry','accepted','failed','suppressed','disabled','uncertain')),
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, lease_token uuid,
 first_attempt_at timestamptz,last_error_code text,accepted_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(payment_id,company_id) REFERENCES payment_requests(id,company_id),
 UNIQUE(payment_id,payment_version,event_type)
);
CREATE INDEX payment_outbox_due ON payment_outbox(state,next_attempt_at);
