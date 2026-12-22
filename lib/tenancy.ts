import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { db } from "./db";
import { HttpError } from "./http-error";
import { hashPassword, validPassword } from "./passwords";

export type CompanyRole = "viewer" | "editor" | "sender" | "admin";
type Client = Pick<PoolClient, "query">;
type CompanyRow = { id: string; name: string; code: string; tenant_id: string; tenant_name: string; role: CompanyRole };
const companyInput=z.object({tenantId:z.uuid(),code:z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/),name:z.string().trim().min(1).max(200)});
const signupInput=z.object({username:z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/),displayName:z.string().trim().min(1).max(100),
 email:z.email().max(255).transform(s=>s.toLowerCase()).optional(),password:z.string().refine(validPassword),tenantName:z.string().trim().min(1).max(200),companyName:z.string().trim().min(1).max(200)});
const companyRole=z.enum(["viewer","editor","sender","admin"]);

export class TenantService {
  constructor(private pool: Pool = db()) {}
  private async transaction<T>(run:(c:PoolClient)=>Promise<T>) {
    const c=await this.pool.connect();
    try { await c.query("BEGIN"); const result=await run(c); await c.query("COMMIT"); return result; }
    catch(e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }
  private async lock(c:Client,tenant:string) {
    const row=await c.query("SELECT id FROM tenants WHERE id=$1 AND status='active' FOR UPDATE",[tenant]);
    if(!row.rowCount) throw new HttpError(403,"Tenant ไม่พร้อมใช้งาน");
  }
  private async governance(c:Client,identity:string,tenant:string,ownerOnly=false) {
    const r=await c.query("SELECT tm.role FROM tenant_memberships tm JOIN profiles p ON p.identity=tm.identity JOIN tenants t ON t.id=tm.tenant_id WHERE tm.identity=$1 AND tm.tenant_id=$2 AND tm.status='active' AND p.status='active' AND t.status='active'",[identity,tenant]);
    if(!r.rowCount || !(ownerOnly?["owner"]:["owner","admin"]).includes(r.rows[0].role)) throw new HttpError(403,ownerOnly?"เฉพาะเจ้าของ Tenant":"ไม่มีสิทธิ์จัดการ Tenant");
    return r.rows[0].role as string;
  }
  private async companyManager(c:Client,identity:string,tenant:string,company:string) {
    const member=await c.query("SELECT 1 FROM active_company_memberships WHERE identity=$1 AND company_id=$2 AND tenant_id=$3 AND role='admin'",[identity,company,tenant]);
    if(!member.rowCount) await this.governance(c,identity,tenant);
  }
  private async audit(c:Client,identity:string,tenant:string,company:string|null,action:string,detail:unknown={}) {
    await c.query("INSERT INTO tenant_audit_events(tenant_id,company_id,actor,action,detail) VALUES($1,$2,$3,$4,$5)",[tenant,company,identity,action,JSON.stringify(detail)]);
  }
  async companies(identity:string):Promise<CompanyRow[]> {
    return (await this.pool.query("SELECT c.id,c.name,c.code,c.tenant_id,t.name AS tenant_name,m.role FROM active_company_memberships m JOIN companies c ON c.id=m.company_id JOIN tenants t ON t.id=c.tenant_id WHERE m.identity=$1 ORDER BY t.name,c.created_at,c.name",[identity])).rows;
  }
  async company(identity:string,id:string) {
    const r=await this.pool.query("SELECT m.role,m.can_review,m.can_approve,c.id,c.name,c.tenant_id FROM active_company_memberships m JOIN companies c ON c.id=m.company_id WHERE m.identity=$1 AND m.company_id=$2",[identity,id]);
    if(!r.rowCount) throw new HttpError(403,"ไม่มีสิทธิ์เข้าบริษัทนี้ หรือสิทธิ์ถูกเพิกถอนแล้ว");
    return r.rows[0] as {role:CompanyRole;can_review:boolean;can_approve:boolean;id:string;name:string;tenant_id:string};
  }
  async dashboard(identity:string) {
    const tenants=await this.pool.query("SELECT t.id,t.name,tm.role FROM tenant_memberships tm JOIN tenants t ON t.id=tm.tenant_id JOIN profiles p ON p.identity=tm.identity WHERE tm.identity=$1 AND tm.status='active' AND t.status='active' AND p.status='active' ORDER BY t.name",[identity]);
    const managed=tenants.rows.filter(t=>t.role==='owner'||t.role==='admin').map(t=>t.id);
    const companies=await this.companies(identity);
    const management=await this.pool.query("SELECT c.id,c.name,c.code,c.tenant_id,c.status FROM companies c WHERE c.tenant_id=ANY($1::uuid[]) OR EXISTS(SELECT 1 FROM active_company_memberships m WHERE m.company_id=c.id AND m.identity=$2 AND m.role='admin') ORDER BY c.name",[managed,identity]);
    const companyIds=management.rows.map(c=>c.id);
    const members=await this.pool.query("SELECT tm.tenant_id,tm.identity,tm.role,tm.status,p.display_name,a.username FROM tenant_memberships tm JOIN profiles p ON p.identity=tm.identity LEFT JOIN password_accounts a ON a.identity=tm.identity WHERE tm.tenant_id=ANY($1::uuid[]) OR EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id=tm.tenant_id AND m.identity=tm.identity AND m.company_id=ANY($2::text[])) ORDER BY p.display_name",[managed,companyIds]);
    const companyMembers=await this.pool.query("SELECT m.tenant_id,m.company_id,m.identity,m.role,m.active,m.can_review,m.can_approve,p.display_name,a.username FROM memberships m JOIN profiles p ON p.identity=m.identity LEFT JOIN password_accounts a ON a.identity=m.identity WHERE m.company_id=ANY($1::text[]) ORDER BY p.display_name",[companyIds]);
    const invitations=await this.pool.query("SELECT id,tenant_id,company_id,username,company_role,expires_at FROM tenant_invitations WHERE company_id=ANY($1::text[]) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC",[companyIds]);
    return {tenants:tenants.rows,companies,managedCompanies:management.rows,members:members.rows,companyMembers:companyMembers.rows,invitations:invitations.rows};
  }
  async signup(raw:unknown,rateKey:string) {
    const input=signupInput.parse(raw);
    // Rate limits commit separately so failed signup cannot roll them back.
    const budget=await this.pool.query("INSERT INTO signup_limits(key) VALUES($1) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN signup_limits.window_start<now()-interval '1 hour' THEN 1 ELSE signup_limits.attempts+1 END,window_start=CASE WHEN signup_limits.window_start<now()-interval '1 hour' THEN now() ELSE signup_limits.window_start END RETURNING attempts",[rateKey]);
    const limit=Number(process.env.CK_SIGNUP_RATE_LIMIT||5);
    if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw new HttpError(503,"การตั้งค่ารับสมัครไม่ถูกต้อง");
    if(budget.rows[0].attempts>limit) throw new HttpError(429,"สมัครบ่อยเกินไป กรุณาลองใหม่ภายหลัง");
    const hash=await hashPassword(input.password),identity="password|"+randomUUID(),tenant=randomUUID(),company=randomUUID();
    return this.transaction(async c=>{
      await c.query("INSERT INTO profiles(identity,display_name,email) VALUES($1,$2,$3)",[identity,input.displayName,input.email??null]);
      await c.query("INSERT INTO tenants(id,name,legacy_bootstrapped) VALUES($1,$2,true)",[tenant,input.tenantName]);
      await c.query("INSERT INTO tenant_memberships(tenant_id,identity,role) VALUES($1,$2,'owner')",[tenant,identity]);
      await c.query("INSERT INTO companies(id,name,tenant_id,code) VALUES($1,$2,$3,'MAIN')",[company,input.companyName,tenant]);
      await c.query("INSERT INTO password_accounts(identity,company_id,username,display_name,password_hash,must_change) VALUES($1,$2,$3,$4,$5,false)",[identity,company,input.username,input.displayName,hash]);
      await c.query("INSERT INTO memberships(identity,company_id,tenant_id,role) VALUES($1,$2,$3,'admin')",[identity,company,tenant]);
      await this.audit(c,identity,tenant,company,"tenant.created");
      return {username:input.username,tenantId:tenant,companyId:company};
    });
  }
  async createCompany(identity:string,raw:unknown) {
    const input=companyInput.parse(raw);
    return this.transaction(async c=>{
      await this.lock(c,input.tenantId); await this.governance(c,identity,input.tenantId);
      const capacity=await c.query("SELECT company_limit,(SELECT count(*) FROM companies WHERE tenant_id=$1 AND status='active') AS used FROM tenants WHERE id=$1",[input.tenantId]);
      if(capacity.rows[0].company_limit!==null && Number(capacity.rows[0].used)>=capacity.rows[0].company_limit) throw new HttpError(409,"จำนวนบริษัทถึงขีดจำกัดของ Tenant");
      const id=randomUUID();
      await c.query("INSERT INTO companies(id,tenant_id,code,name) VALUES($1,$2,$3,$4)",[id,input.tenantId,input.code,input.name]);
      await c.query("INSERT INTO memberships(identity,company_id,tenant_id,role) VALUES($1,$2,$3,'admin')",[identity,id,input.tenantId]);
      await this.audit(c,identity,input.tenantId,id,"company.created"); return {companyId:id};
    });
  }
  async setCompanyMember(identity:string,raw:unknown) {
    const b=z.object({tenantId:z.uuid(),companyId:z.string().min(1).max(200),identity:z.string().min(1).max(200),role:companyRole,active:z.boolean()}).parse(raw);
    return this.transaction(async c=>{
      await this.lock(c,b.tenantId); await this.companyManager(c,identity,b.tenantId,b.companyId);
      if(identity===b.identity) throw new HttpError(400,"ใช้ผู้ดูแลคนอื่นเพื่อเปลี่ยนสิทธิ์บริษัทของตนเอง");
      const target=await c.query("SELECT tm.identity FROM tenant_memberships tm JOIN profiles p ON p.identity=tm.identity WHERE tm.tenant_id=$1 AND tm.identity=$2 AND tm.status='active' AND p.status='active'",[b.tenantId,b.identity]);
      if(!target.rowCount) throw new HttpError(403,"ต้องเป็นสมาชิก Tenant ที่ active ก่อน");
      const company=await c.query("SELECT id FROM companies WHERE tenant_id=$1 AND id=$2 AND status='active'",[b.tenantId,b.companyId]);
      if(!company.rowCount) throw new HttpError(404,"ไม่พบบริษัทใน Tenant นี้");
      await c.query("INSERT INTO memberships(identity,company_id,tenant_id,role,active) VALUES($1,$2,$3,$4,$5) ON CONFLICT(identity,company_id) DO UPDATE SET role=$4,active=$5,can_review=CASE WHEN $4='viewer' THEN false ELSE memberships.can_review END,can_approve=CASE WHEN $4='viewer' THEN false ELSE memberships.can_approve END",[b.identity,b.companyId,b.tenantId,b.role,b.active]);
      await this.audit(c,identity,b.tenantId,b.companyId,"company.member.updated",{identity:b.identity,role:b.role,active:b.active});
    });
  }
  async setTenantMember(identity:string,raw:unknown) {
    const b=z.object({tenantId:z.uuid(),identity:z.string().min(1).max(200),role:z.enum(["owner","admin","member"]),status:z.enum(["active","suspended","removed"])}).parse(raw);
    return this.transaction(async c=>{
      await this.lock(c,b.tenantId); await this.governance(c,identity,b.tenantId,true);
      const target=await c.query("SELECT tm.identity,p.status AS user_status FROM tenant_memberships tm JOIN profiles p ON p.identity=tm.identity WHERE tm.tenant_id=$1 AND tm.identity=$2 FOR UPDATE",[b.tenantId,b.identity]);
      if(!target.rowCount) throw new HttpError(404,"ไม่พบสมาชิก Tenant");
      if(b.role==='owner' && (b.status!=='active'||target.rows[0].user_status!=='active')) throw new HttpError(400,"เจ้าของ Tenant ต้องเป็นผู้ใช้ที่ active");
      const remaining=await c.query("SELECT 1 FROM tenant_memberships tm JOIN profiles p ON p.identity=tm.identity WHERE tm.tenant_id=$1 AND tm.identity<>$2 AND tm.role='owner' AND tm.status='active' AND p.status='active' LIMIT 1",[b.tenantId,b.identity]);
      if(!(b.role==='owner'&&b.status==='active') && !remaining.rowCount) throw new HttpError(409,"ต้องมีเจ้าของ Tenant ที่ active อย่างน้อยหนึ่งคน");
      await c.query("UPDATE tenant_memberships SET role=$1,status=$2 WHERE tenant_id=$3 AND identity=$4",[b.role,b.status,b.tenantId,b.identity]);
      await this.audit(c,identity,b.tenantId,null,"tenant.member.updated",{identity:b.identity,role:b.role,status:b.status});
    });
  }
  async invite(identity:string,raw:unknown) {
    const b=z.object({tenantId:z.uuid(),companyId:z.string().min(1).max(200),username:z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/),role:companyRole}).parse(raw);
    return this.transaction(async c=>{
      await this.lock(c,b.tenantId); await this.companyManager(c,identity,b.tenantId,b.companyId);
      if(!(await c.query("SELECT id FROM companies WHERE tenant_id=$1 AND id=$2 AND status='active'",[b.tenantId,b.companyId])).rowCount) throw new HttpError(404,"ไม่พบบริษัทใน Tenant นี้");
      const token=randomBytes(32).toString("hex"),id=randomUUID();
      await c.query("INSERT INTO tenant_invitations(id,tenant_id,company_id,username,company_role,token_hash,invited_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '7 days')",[id,b.tenantId,b.companyId,b.username,b.role,createHash("sha256").update(token).digest("hex"),identity]);
      await this.audit(c,identity,b.tenantId,b.companyId,"invitation.created",{invitationId:id}); return {id,token};
    });
  }
  async revokeInvite(identity:string,id:string) {
    z.uuid().parse(id);
    return this.transaction(async c=>{
      const hint=await c.query("SELECT tenant_id,company_id FROM tenant_invitations WHERE id=$1",[id]);
      if(!hint.rowCount) throw new HttpError(404,"ไม่พบคำเชิญ");
      const tenant=hint.rows[0].tenant_id; await this.lock(c,tenant); await this.companyManager(c,identity,tenant,hint.rows[0].company_id);
      await c.query("UPDATE tenant_invitations SET revoked_at=now() WHERE id=$1 AND accepted_at IS NULL",[id]);
      await this.audit(c,identity,tenant,null,"invitation.revoked",{invitationId:id});
    });
  }
  async acceptInvite(identity:string,token:string) {
    if(!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(400,"คำเชิญไม่ถูกต้อง");
    const hash=createHash("sha256").update(token).digest("hex");
    return this.transaction(async c=>{
      const hint=await c.query("SELECT tenant_id FROM tenant_invitations WHERE token_hash=$1",[hash]);
      if(!hint.rowCount) throw new HttpError(404,"ไม่พบคำเชิญ");
      const tenant=hint.rows[0].tenant_id; await this.lock(c,tenant);
      const r=await c.query("SELECT * FROM tenant_invitations WHERE token_hash=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE",[hash]);
      if(!r.rowCount) throw new HttpError(403,"คำเชิญหมดอายุ ถูกยกเลิก หรือใช้แล้ว");
      const invite=r.rows[0]; await this.companyManager(c,invite.invited_by,tenant,invite.company_id);
      const user=await c.query("SELECT a.username FROM password_accounts a JOIN profiles p ON p.identity=a.identity WHERE a.identity=$1 AND p.status='active' AND NOT a.must_change",[identity]);
      if(user.rows[0]?.username!==invite.username) throw new HttpError(403,"เข้าสู่ระบบด้วยชื่อผู้ใช้ที่ได้รับเชิญ");
      const tm=await c.query("SELECT status FROM tenant_memberships WHERE tenant_id=$1 AND identity=$2",[tenant,identity]);
      const cm=await c.query("SELECT active FROM memberships WHERE company_id=$1 AND identity=$2",[invite.company_id,identity]);
      if((tm.rowCount&&tm.rows[0].status!=='active') || (cm.rowCount&&!cm.rows[0].active)) throw new HttpError(403,"สมาชิกถูกระงับ ต้องให้เจ้าของ Tenant ตรวจสอบก่อน");
      const company=await c.query("SELECT id FROM companies WHERE tenant_id=$1 AND id=$2 AND status='active'",[tenant,invite.company_id]);
      if(!company.rowCount) throw new HttpError(403,"บริษัทไม่พร้อมใช้งาน");
      await c.query("INSERT INTO tenant_memberships(tenant_id,identity) VALUES($1,$2) ON CONFLICT DO NOTHING",[tenant,identity]);
      // An invitation to an existing member never silently replaces existing grants.
      await c.query("INSERT INTO memberships(identity,company_id,tenant_id,role) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",[identity,invite.company_id,tenant,invite.company_role]);
      await c.query("UPDATE tenant_invitations SET accepted_at=now(),accepted_by=$2 WHERE id=$1",[invite.id,identity]);
      await this.audit(c,identity,tenant,invite.company_id,"invitation.accepted"); return {companyId:invite.company_id as string};
    });
  }
}
