-- Add tenant governance without moving business data or changing company IDs.
CREATE TABLE tenants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN('active','suspended','closed')),
 company_limit integer CHECK(company_limit IS NULL OR company_limit>0),
 legacy_bootstrapped boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE profiles ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK(status IN('active','disabled'));
ALTER TABLE profiles ADD COLUMN email text;
CREATE UNIQUE INDEX profiles_email_unique ON profiles(lower(email)) WHERE email IS NOT NULL;
ALTER TABLE companies ADD COLUMN tenant_id uuid REFERENCES tenants(id);
ALTER TABLE companies ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK(status IN('active','archived'));
ALTER TABLE companies ADD COLUMN code text;
ALTER TABLE companies ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

-- Preserve each legacy company's previous isolation; do not merge unrelated customers.
DO $$ DECLARE c record; t uuid; BEGIN
 FOR c IN SELECT id,name FROM companies ORDER BY id LOOP
   INSERT INTO tenants(name) VALUES(c.name) RETURNING id INTO t;
   UPDATE companies SET tenant_id=t,code=id WHERE id=c.id;
 END LOOP;
END $$;
CREATE FUNCTION assign_legacy_tenant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.tenant_id IS NULL THEN
   INSERT INTO tenants(name) VALUES(NEW.name) RETURNING id INTO NEW.tenant_id;
 END IF;
 IF NEW.code IS NULL THEN NEW.code=NEW.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER companies_legacy_tenant BEFORE INSERT ON companies FOR EACH ROW EXECUTE FUNCTION assign_legacy_tenant();
ALTER TABLE companies ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE companies ALTER COLUMN code SET NOT NULL;
ALTER TABLE companies ADD UNIQUE(tenant_id,id);
ALTER TABLE companies ADD UNIQUE(tenant_id,code);

CREATE TABLE tenant_memberships (
 tenant_id uuid NOT NULL REFERENCES tenants(id), identity text NOT NULL REFERENCES profiles(identity),
 role text NOT NULL DEFAULT 'member' CHECK(role IN('owner','admin','member')),
 status text NOT NULL DEFAULT 'active' CHECK(status IN('active','suspended','removed')),
 joined_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,identity)
);
CREATE INDEX tenant_memberships_identity ON tenant_memberships(identity,tenant_id);
INSERT INTO tenant_memberships(tenant_id,identity,role)
 SELECT c.tenant_id,m.identity,CASE WHEN m.role='admin' AND m.active THEN 'owner' ELSE 'member' END
 FROM memberships m JOIN companies c ON c.id=m.company_id;
UPDATE tenants t SET legacy_bootstrapped=true WHERE EXISTS(
 SELECT 1 FROM tenant_memberships tm WHERE tm.tenant_id=t.id AND tm.role='owner' AND tm.status='active'
);

ALTER TABLE memberships ADD COLUMN tenant_id uuid;
UPDATE memberships m SET tenant_id=c.tenant_id FROM companies c WHERE c.id=m.company_id;
CREATE FUNCTION assign_membership_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t uuid; boot boolean; BEGIN
 SELECT tenant_id INTO t FROM companies WHERE id=NEW.company_id;
 IF t IS NULL OR (NEW.tenant_id IS NOT NULL AND NEW.tenant_id<>t) THEN
   RAISE EXCEPTION 'membership_company_tenant_mismatch' USING ERRCODE='23514';
 END IF;
 NEW.tenant_id=t;
 INSERT INTO tenant_memberships(tenant_id,identity) VALUES(t,NEW.identity) ON CONFLICT DO NOTHING;
 -- Compatibility for existing CLI/local seeds: only the first bootstrap may promote owners.
 SELECT legacy_bootstrapped INTO boot FROM tenants WHERE id=t FOR UPDATE;
 IF NOT boot AND NEW.active AND NEW.role='admin' THEN
   UPDATE tenant_memberships SET role='owner' WHERE tenant_id=t AND identity=NEW.identity;
   UPDATE tenants SET legacy_bootstrapped=true WHERE id=t;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER memberships_tenant BEFORE INSERT OR UPDATE OF company_id,tenant_id ON memberships
 FOR EACH ROW EXECUTE FUNCTION assign_membership_tenant();
ALTER TABLE memberships ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE memberships ADD FOREIGN KEY(tenant_id,company_id) REFERENCES companies(tenant_id,id);
ALTER TABLE memberships ADD FOREIGN KEY(tenant_id,identity) REFERENCES tenant_memberships(tenant_id,identity);
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK(role IN('viewer','editor','sender','admin'));

CREATE VIEW active_company_memberships AS
 SELECT m.identity,m.company_id,m.role,m.active,
 CASE WHEN m.role='viewer' THEN false ELSE m.can_review END AS can_review,
 CASE WHEN m.role='viewer' THEN false ELSE m.can_approve END AS can_approve,m.tenant_id
 FROM memberships m JOIN companies c ON c.id=m.company_id AND c.tenant_id=m.tenant_id
 JOIN tenants t ON t.id=c.tenant_id JOIN profiles p ON p.identity=m.identity
 JOIN tenant_memberships tm ON tm.tenant_id=m.tenant_id AND tm.identity=m.identity
 WHERE m.active AND c.status='active' AND t.status='active' AND p.status='active' AND tm.status='active';

CREATE TABLE tenant_invitations (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id text NOT NULL,
 username text NOT NULL CHECK(username ~ '^[a-z0-9._-]{3,40}$'),
 company_role text NOT NULL CHECK(company_role IN('viewer','editor','sender','admin')),
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 invited_by text NOT NULL, expires_at timestamptz NOT NULL,
 accepted_at timestamptz, accepted_by text REFERENCES profiles(identity), revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,company_id) REFERENCES companies(tenant_id,id),
 FOREIGN KEY(tenant_id,invited_by) REFERENCES tenant_memberships(tenant_id,identity),
 CHECK(expires_at>created_at), CHECK((accepted_at IS NULL)=(accepted_by IS NULL)),
 CHECK(accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX tenant_invitations_company ON tenant_invitations(tenant_id,company_id,created_at DESC);
CREATE TABLE tenant_audit_events (
 id bigserial PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), company_id text,
 actor text NOT NULL REFERENCES profiles(identity), action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(tenant_id,company_id) REFERENCES companies(tenant_id,id)
);
CREATE INDEX tenant_audit_scope ON tenant_audit_events(tenant_id,company_id,created_at DESC);
CREATE TABLE signup_limits (
 key text PRIMARY KEY, attempts integer NOT NULL DEFAULT 1, window_start timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE company_flow_connections (
 tenant_id uuid NOT NULL, company_id text NOT NULL, environment text NOT NULL CHECK(environment IN('sandbox','production')),
 credentials_ciphertext text NOT NULL, allow_submission boolean NOT NULL DEFAULT false,
 updated_by text NOT NULL REFERENCES profiles(identity), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,environment), FOREIGN KEY(tenant_id,company_id) REFERENCES companies(tenant_id,id)
);
