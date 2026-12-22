CREATE TABLE payment_summary_settings (
 company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL CHECK(mode IN ('mock','live')), environment text NOT NULL,
 enabled boolean NOT NULL DEFAULT false, send_time text CHECK(send_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,mode,environment), CHECK(NOT enabled OR send_time IS NOT NULL)
);
CREATE TABLE payment_summary_runs (
 id uuid PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), mode text NOT NULL, environment text NOT NULL,
 report_date date NOT NULL, kind text NOT NULL CHECK(kind IN ('manual','automatic')), digest text NOT NULL,
 destination text NOT NULL, config_version integer NOT NULL, requested_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,mode,environment,report_date,kind,digest,config_version)
);
CREATE UNIQUE INDEX payment_summary_one_automatic_day ON payment_summary_runs(company_id,mode,environment,report_date) WHERE kind='automatic';
CREATE TABLE payment_summary_outbox (
 id uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES payment_summary_runs(id), part integer NOT NULL CHECK(part>0),
 message jsonb NOT NULL, retry_key uuid NOT NULL UNIQUE,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','retry','accepted','failed','suppressed')),
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 first_attempt_at timestamptz, lease_until timestamptz, lease_token uuid, last_error_code text,
 accepted_at timestamptz, UNIQUE(run_id,part)
);
CREATE INDEX payment_summary_due ON payment_summary_outbox(state,next_attempt_at);
