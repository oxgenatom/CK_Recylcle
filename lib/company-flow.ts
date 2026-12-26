import "server-only";
import { createCipheriv,createDecipheriv,randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { db } from "./db";
import { HttpError } from "./http-error";
import { multiTenantEnabled } from "./tenancy-config";
import { loadCompanyFlowScope } from "./flowaccount/company-scope";
import { catalogConfig, SANDBOX_BASE, PRODUCTION_BASE } from "./flowaccount/config";
import { CatalogTransport } from "./flowaccount/transport";
import { inheritCompanyLineConfiguration } from "./payments/line-settings";
type Env=Record<string,string|undefined>;
function key(env:Env) {
  const value=env.CK_INTEGRATION_ENCRYPTION_KEY||"";
  if(!/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value,"base64").length!==32 || Buffer.from(value,"base64").toString("base64")!==value)
    throw new HttpError(503,"ต้องตั้ง CK_INTEGRATION_ENCRYPTION_KEY เป็น Base64 ขนาด 32 ไบต์บนเซิร์ฟเวอร์");
  return Buffer.from(value,"base64");
}
export function encryptCompanyFlow(value:unknown,company:string,environment:string,env:Env) {
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key(env),iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["ck-flow","v1",company,environment])));
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
  return ["v1",iv.toString("base64"),cipher.getAuthTag().toString("base64"),encrypted.toString("base64")].join(".");
}
export function decryptCompanyFlow(value:string,company:string,environment:string,env:Env) {
  const encryptionKey=key(env);
  try {
    const [version,iv,tag,data,...extra]=value.split(".");
    if(version!=="v1"||extra.length||!iv||!tag||!data) throw Error("format");
    const decipher=createDecipheriv("aes-256-gcm",encryptionKey,Buffer.from(iv,"base64"));
    decipher.setAAD(Buffer.from(JSON.stringify(["ck-flow","v1",company,environment])));
    decipher.setAuthTag(Buffer.from(tag,"base64"));
    return z.object({clientId:z.string().min(1).max(4096),clientSecret:z.string().min(1).max(4096)}).parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(data,"base64")),decipher.final()]).toString("utf8")));
  } catch { throw new HttpError(503,"อ่านการเชื่อมต่อ FlowAccount ไม่สำเร็จ กรุณาตรวจคีย์เข้ารหัส"); }
}
export async function loadCompanyFlowEnvironment(company:string|undefined,env:Env=process.env,pool?:Pick<Pool,"query">):Promise<Env> {
  if(!multiTenantEnabled(env)||env.FLOW_MODE!=="live") return env;
  if(!company) throw new HttpError(503,"ต้องระบุบริษัทสำหรับ FlowAccount");
  const queryable=pool||db();
  env=await loadCompanyFlowScope(company,env,queryable);
  const environment=env.FLOW_ENVIRONMENT==="production"?"production":"sandbox";
  const {rows}=await queryable.query("SELECT credentials_ciphertext,allow_submission FROM company_flow_connections f JOIN companies c ON c.id=f.company_id AND c.tenant_id=f.tenant_id JOIN tenants t ON t.id=c.tenant_id WHERE f.company_id=$1 AND f.environment=$2 AND c.status='active' AND t.status='active'",[company,environment]);
  if(!rows.length) {
    // Only the explicitly configured legacy company can use deployment credentials.
    if(company===(env.CK_LEGACY_COMPANY_ID||env.APP_COMPANY_ID)) return env;
    throw new HttpError(503,"กรุณาตั้งค่าการเชื่อมต่อ FlowAccount สำหรับบริษัทนี้ก่อน");
  }
  const credential=decryptCompanyFlow(rows[0].credentials_ciphertext,company,environment,env);
  return {...env,FLOW_CLIENT_ID:credential.clientId,FLOW_CLIENT_SECRET:credential.clientSecret,
    FLOW_PRODUCTION_CLIENT_ID:credential.clientId,FLOW_PRODUCTION_CLIENT_SECRET:credential.clientSecret,
    FLOW_PRODUCTION_SUBMISSION_ENABLED:env.FLOW_PRODUCTION_SUBMISSION_ENABLED==="true"&&rows[0].allow_submission?"true":"false",
    FLOW_SANDBOX_WRITE_APPROVED:env.FLOW_SANDBOX_WRITE_APPROVED==="true"&&rows[0].allow_submission?"true":"false"};
}
export async function saveCompanyFlow(identity:string,raw:unknown,pool:Pool=db(),env:Env=process.env) {
  const b=z.object({companyId:z.string().min(1).max(200),environment:z.enum(["sandbox","production"]),clientId:z.string().trim().max(4096).default(""),clientSecret:z.string().trim().max(4096).default(""),allowSubmission:z.boolean().default(false)}).parse(raw);
  if(Boolean(b.clientId)!==Boolean(b.clientSecret))throw new HttpError(400,"กรอก Client ID และ Client Secret ใหม่ให้ครบทั้งสองช่อง หรือเว้นว่างเพื่อใช้ข้อมูลเดิม");
  const c=await pool.connect();
  try {
    await c.query("BEGIN");
    const member=await c.query("SELECT m.tenant_id FROM active_company_memberships m WHERE m.identity=$1 AND m.company_id=$2 AND m.role='admin' FOR SHARE",[identity,b.companyId]);
    if(!member.rowCount) throw new HttpError(403,"เฉพาะผู้ดูแลบริษัทที่ active");
    const tenant=member.rows[0].tenant_id;
    const company=await c.query("SELECT flow_environment FROM companies WHERE id=$1 FOR UPDATE",[b.companyId]);
    const previousEnvironment=company.rows[0].flow_environment||env.FLOW_ENVIRONMENT||"sandbox";
    const switched=previousEnvironment!==b.environment;
    const outstanding=await c.query("SELECT 1 FROM receiving_documents WHERE company_id=$1 AND mode='live' AND status IN('submitting','unknown') UNION ALL SELECT 1 FROM submission_jobs WHERE company_id=$1 AND status='running' UNION ALL SELECT 1 FROM payment_slip_sync_jobs WHERE company_id=$1 AND state='sending' UNION ALL SELECT 1 FROM payment_requests WHERE company_id=$1 AND mode='live' AND (source_snapshot->'billCorrection'->>'state' IN('preparing','sending','uncertain') OR source_snapshot->'flowBillBankSync'->>'state' IN('preparing','sending','uncertain')) LIMIT 1",[b.companyId]);
    if(outstanding.rowCount)throw new HttpError(409,"มีงานส่งค้างหรือยังไม่ทราบผล กรุณาตรวจสอบให้จบก่อนเปลี่ยนการเชื่อมต่อ");
    const existing=(await c.query("SELECT credentials_ciphertext FROM company_flow_connections WHERE company_id=$1 AND environment=$2",[b.companyId,b.environment])).rows[0];
    const previous=existing?decryptCompanyFlow(existing.credentials_ciphertext,b.companyId,b.environment,env):undefined;
    const legacy=b.companyId===(env.CK_LEGACY_COMPANY_ID||env.APP_COMPANY_ID);
    const credential=b.clientId?{clientId:b.clientId,clientSecret:b.clientSecret}:previous||(legacy?{clientId:b.environment==="production"?env.FLOW_PRODUCTION_CLIENT_ID:env.FLOW_CLIENT_ID,clientSecret:b.environment==="production"?env.FLOW_PRODUCTION_CLIENT_SECRET:env.FLOW_CLIENT_SECRET}:undefined);
    if(!credential?.clientId||!credential.clientSecret)throw new HttpError(400,"ยังไม่มีข้อมูล API สำหรับสภาพแวดล้อมนี้ กรุณากรอก Client ID และ Client Secret");
    if(env.FLOW_MODE==="live") {
      try {
        const config=catalogConfig({...env,FLOW_ENVIRONMENT:b.environment,FLOW_BASE_URL:b.environment==="sandbox"?SANDBOX_BASE:PRODUCTION_BASE,FLOW_API_APPROVED:"true",FLOW_CLIENT_ID:credential.clientId,FLOW_CLIENT_SECRET:credential.clientSecret,FLOW_PRODUCTION_CLIENT_ID:credential.clientId,FLOW_PRODUCTION_CLIENT_SECRET:credential.clientSecret});
        await new CatalogTransport(config).token();
      } catch {throw new HttpError(422,"เชื่อมต่อ FlowAccount ไม่สำเร็จ กรุณาตรวจคีย์ให้ตรงกับ Sandbox หรือ Production ที่เลือก ระบบยังใช้การตั้งค่าเดิม");}
    }
    const changed=!previous||previous.clientId!==credential.clientId||previous.clientSecret!==credential.clientSecret;
    const ciphertext=changed?encryptCompanyFlow(credential,b.companyId,b.environment,env):existing.credentials_ciphertext;
    await c.query("INSERT INTO company_flow_connections(tenant_id,company_id,environment,credentials_ciphertext,allow_submission,updated_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(company_id,environment) DO UPDATE SET credentials_ciphertext=$4,allow_submission=$5,updated_by=$6,updated_at=now()",[tenant,b.companyId,b.environment,ciphertext,b.allowSubmission,identity]);
    const line=await inheritCompanyLineConfiguration(c,b.companyId,b.environment,env);
    await c.query("UPDATE companies SET flow_environment=$2 WHERE id=$1",[b.companyId,b.environment]);
    // Credentials changing invalidates that company's old upstream snapshots only.
    if(changed)await c.query("DELETE FROM master_cache WHERE company_id=$1 AND mode='live' AND kind IN($2,$3)",[b.companyId,"catalog:"+b.environment,"catalog:"+b.environment+":progress"]);
    if(changed||switched) {
    const affected=await c.query("UPDATE receiving_documents SET status='draft',version=version+1,updated_at=now(),updated_by=$2 WHERE company_id=$1 AND mode='live' AND COALESCE(body->>'catalogEnvironment','sandbox')=$3 AND status IN('pending_review','approved') RETURNING id",[b.companyId,identity,b.environment]);
    for(const document of affected.rows) {
      await c.query("UPDATE draft_reviews SET status='invalidated',decided_by=$2,decided_at=now(),reason='company_flow_connection_changed' WHERE document_id=$1 AND status IN('pending','approved')",[document.id,identity]);
      await c.query("INSERT INTO audit_events(document_id,actor,action,detail) VALUES($1,$2,'approval_invalidated',$3)",[document.id,identity,JSON.stringify({reason:'company_flow_connection_changed'})]);
    }
    }
    if(changed||switched||!b.allowSubmission)await c.query("UPDATE submission_jobs SET status='blocked',finished_at=now(),error_code='company_flow_connection_changed' WHERE company_id=$1 AND status='queued'",[b.companyId]);
    await c.query("INSERT INTO tenant_audit_events(tenant_id,company_id,actor,action,detail) VALUES($1,$2,$3,'company.flow.updated',$4)",[tenant,b.companyId,identity,JSON.stringify({environment:b.environment,previousEnvironment,allowSubmission:b.allowSubmission,credentialsChanged:changed,lineConnectionInherited:line.copied})]);
    await c.query("COMMIT");
  } catch(e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  return {ok:true};
}

// Read metadata only: never select or return credentials to a browser.
export async function getCompanyFlowStatus(identity:string,company:string,pool:Pick<Pool,"query">=db(),env:Env=process.env) {
  const membership=await pool.query("SELECT c.name,c.flow_environment FROM active_company_memberships m JOIN companies c ON c.id=m.company_id WHERE m.identity=$1 AND m.company_id=$2 AND m.role='admin'",[identity,company]);
  if(!membership.rowCount)throw new HttpError(403,"เฉพาะผู้ดูแลบริษัทที่ active");
  const {rows}=await pool.query("SELECT environment,allow_submission,updated_at FROM company_flow_connections WHERE company_id=$1",[company]);
  const activeEnvironment=membership.rows[0].flow_environment||(env.FLOW_ENVIRONMENT==="production"?"production":"sandbox");
  const legacy=company===(env.CK_LEGACY_COMPANY_ID||env.APP_COMPANY_ID);
  const connection=(environment:"sandbox"|"production")=>{
    const row=rows.find(r=>r.environment===environment);
    const server=legacy&&!!(environment==="production"?env.FLOW_PRODUCTION_CLIENT_ID&&env.FLOW_PRODUCTION_CLIENT_SECRET:env.FLOW_CLIENT_ID&&env.FLOW_CLIENT_SECRET);
    return {
      source:row?"database" as const:server?"server" as const:"none" as const,
      allowSubmission:row?row.allow_submission:!!(server&&(environment==="production"?env.FLOW_PRODUCTION_SUBMISSION_ENABLED==="true":env.FLOW_SANDBOX_WRITE_APPROVED==="true")),
      updatedAt:row?.updated_at??null,
    };
  };
  return {companyName:String(membership.rows[0].name),activeEnvironment,connections:{sandbox:connection("sandbox"),production:connection("production")}};
}
