import nextEnv from "@next/env";
import { register } from "node:module";
nextEnv.loadEnvConfig(process.cwd());
register("./server-cli-loader.mjs",import.meta.url);
const {db}=await import("../lib/db");
const {verifyRuntimeTarget}=await import("../lib/staging");
try {
  await verifyRuntimeTarget(db());
  const tables=await db().query("SELECT to_regclass('tenant_memberships') AS tenants,to_regclass('active_company_memberships') AS access");
  if(!tables.rows[0].tenants||!tables.rows[0].access)throw Error("apply_migration_017_first");
  const ownerless=await db().query("SELECT count(*)::int AS n FROM tenants t WHERE t.status='active' AND EXISTS(SELECT 1 FROM tenant_memberships tm WHERE tm.tenant_id=t.id) AND NOT EXISTS(SELECT 1 FROM tenant_memberships tm JOIN profiles p ON p.identity=tm.identity WHERE tm.tenant_id=t.id AND tm.role='owner' AND tm.status='active' AND p.status='active')");
  const counts=await db().query("SELECT (SELECT count(*)::int FROM tenants) AS tenants,(SELECT count(*)::int FROM companies) AS companies");
  console.log(JSON.stringify({...counts.rows[0],tenantsWithoutActiveOwner:ownerless.rows[0].n,mode:"read-only",integrationEncryptionKeyConfigured:Boolean(process.env.CK_INTEGRATION_ENCRYPTION_KEY)}));
  if(ownerless.rows[0].n>0)throw Error("assign_an_owner_to_legacy_tenants_before_enabling");
} finally {await db().end();}
