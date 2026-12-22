CREATE TABLE receipt_print_settings (
 company_id text NOT NULL REFERENCES companies(id),
 mode text NOT NULL CHECK(mode IN ('mock','live')),
 environment text NOT NULL,
 settings jsonb NOT NULL CHECK(jsonb_typeof(settings)='object'),
 version integer NOT NULL DEFAULT 1 CHECK(version > 0),
 updated_by text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,mode,environment)
);
