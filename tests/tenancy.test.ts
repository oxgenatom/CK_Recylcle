import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomBytes,randomUUID } from "node:crypto";
import { readFile,readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
register("../scripts/server-cli-loader.mjs",import.meta.url);
const {TenantService}=await import("../lib/tenancy");
const {saveCompanyFlow,loadCompanyFlowEnvironment,encryptCompanyFlow,decryptCompanyFlow,getCompanyFlowStatus}=await import("../lib/company-flow");

test("CK tenants: migration, global users, company access, invitations and isolated integrations",async t=>{
  const memory=await PGlite.create();
  const previous={...process.env},previousFetch=globalThis.fetch;
  globalThis.fetch=async(input)=>{
    assert.match(String(input),/^https:\/\/openapi\.flowaccount\.com\/(test|v1)\/token$/);
    return Response.json({access_token:"synthetic-validation-token",token_type:"Bearer",expires_in:86400});
  };
  const globalDb=globalThis as unknown as {ckPool?:Pool}; const oldPool=globalDb.ckPool;
  const query=async(sql:string,values:unknown[]=[])=>{const r=await memory.query<Record<string,any>>(sql,values);return {...r,rowCount:r.rows.length||r.affectedRows};};
  const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
  globalDb.ckPool=pool;
  Object.assign(process.env,{CK_MULTI_TENANT_ENABLED:"true",CK_SIGNUP_RATE_LIMIT:"5",FLOW_MODE:"mock",APP_COMPANY_ID:"legacy",DATABASE_URL:"postgres://postgres@127.0.0.1/tenancy-unit",CK_INTEGRATION_ENCRYPTION_KEY:randomBytes(32).toString("base64")});
  try {
    for(const name of (await readdir("migrations")).filter(n=>n.endsWith(".sql")).sort()) await memory.exec(await readFile("migrations/"+name,"utf8"));
    const service=new TenantService(pool);
    await t.test("legacy provisioning creates a distinct tenant and first active admin owner",async()=>{
      await memory.exec("INSERT INTO companies(id,name) VALUES('legacy','CK legacy'),('isolated','Other legacy');INSERT INTO profiles(identity) VALUES('legacy-owner'),('legacy-viewer');INSERT INTO memberships(identity,company_id,role) VALUES('legacy-owner','legacy','admin'),('legacy-viewer','legacy','editor');");
      const companies=await query("SELECT tenant_id FROM companies ORDER BY id");
      assert.notEqual(companies.rows[0].tenant_id,companies.rows[1].tenant_id);
      assert.equal((await query("SELECT role FROM tenant_memberships WHERE identity='legacy-owner'")).rows[0].role,"owner");
    });
    const first=await service.signup({username:"tenant-owner-one",password:"Synthetic-Password-2026!",displayName:"Owner One",tenantName:"Tenant One",companyName:"Company One"},"fixture-ip-one");
    const second=await service.signup({username:"tenant-owner-two",password:"Synthetic-Password-2026!",displayName:"Owner Two",tenantName:"Tenant Two",companyName:"Company Two"},"fixture-ip-two");
    const owner1=(await query("SELECT identity FROM password_accounts WHERE username='tenant-owner-one'")).rows[0].identity as string;
    const owner2=(await query("SELECT identity FROM password_accounts WHERE username='tenant-owner-two'")).rows[0].identity as string;
    await t.test("signup creates owner, first company and non-forced hashed password atomically",async()=>{
      assert.equal((await service.companies(owner1)).length,1);
      const row=(await query("SELECT password_hash,must_change FROM password_accounts WHERE identity=$1",[owner1])).rows[0];
      assert.match(String(row.password_hash),/^scrypt\$/);assert.equal(row.must_change,false);
      assert.equal((await service.dashboard(owner1)).tenants[0].role,"owner");
      const before=(await query("SELECT count(*) FROM tenants")).rows[0].count;
      await assert.rejects(service.signup({username:"tenant-owner-one",password:"Synthetic-Password-2026!",displayName:"Duplicate",tenantName:"Duplicate",companyName:"Duplicate"},"duplicate-ip"));
      assert.equal((await query("SELECT count(*) FROM tenants")).rows[0].count,before);
    });
    const added=await service.createCompany(owner1,{tenantId:first.tenantId,code:"SECOND",name:"Second company"});
    await t.test("company creation and access are tenant-scoped",async()=>{
      assert.equal((await service.companies(owner1)).length,2);
      await assert.rejects(service.company(owner2,added.companyId),/ไม่มีสิทธิ์/);
      await assert.rejects(service.createCompany(owner2,{tenantId:first.tenantId,code:"ESCALATE",name:"Unauthorized"}),/ไม่มีสิทธิ์/);
      await query("UPDATE tenants SET company_limit=2 WHERE id=$1",[first.tenantId]);
      await assert.rejects(service.createCompany(owner1,{tenantId:first.tenantId,code:"LIMIT",name:"Over quota"}),/ขีดจำกัด/);
      await assert.rejects(query("INSERT INTO memberships(identity,company_id,tenant_id,role) VALUES($1,$2,$3,'admin')",[owner2,added.companyId,second.tenantId]),/mismatch/);
    });
    const invitation=await service.invite(owner1,{tenantId:first.tenantId,companyId:added.companyId,username:"tenant-owner-two",role:"viewer"});
    await t.test("invitations store hashes and reject wrong identity and reuse",async()=>{
      assert.notEqual((await query("SELECT token_hash FROM tenant_invitations WHERE id=$1",[invitation.id])).rows[0].token_hash,invitation.token);
      await assert.rejects(service.acceptInvite(owner1,invitation.token),/ชื่อผู้ใช้/);
      const joined=await service.acceptInvite(owner2,invitation.token);assert.equal(joined.companyId,added.companyId);
      assert.equal((await service.companies(owner2)).length,2);
      assert.equal((await service.company(owner2,added.companyId)).role,"viewer");
      await assert.rejects(service.acceptInvite(owner2,invitation.token),/หมดอายุ|ใช้แล้ว/);
      assert.equal((await query("SELECT count(*) FROM password_accounts WHERE identity=$1",[owner2])).rows[0].count,1);
    });
    await t.test("expired and revoked invitations never create membership",async()=>{
      const expired=await service.invite(owner1,{tenantId:first.tenantId,companyId:first.companyId,username:"tenant-owner-two",role:"editor"});
      await query("UPDATE tenant_invitations SET created_at=now()-interval '10 days',expires_at=now()-interval '1 day' WHERE id=$1",[expired.id]);
      await assert.rejects(service.acceptInvite(owner2,expired.token),/หมดอายุ/);
      const revoked=await service.invite(owner1,{tenantId:first.tenantId,companyId:first.companyId,username:"tenant-owner-two",role:"editor"});
      await service.revokeInvite(owner1,revoked.id);await assert.rejects(service.acceptInvite(owner2,revoked.token),/ยกเลิก/);
      await assert.rejects(service.company(owner2,first.companyId),/ไม่มีสิทธิ์/);
    });
    await t.test("members cannot self-escalate or remove the last owner",async()=>{
      await assert.rejects(service.setCompanyMember(owner2,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:"admin",active:true}),/ไม่มีสิทธิ์/);
      await assert.rejects(service.setTenantMember(owner1,{tenantId:first.tenantId,identity:owner1,role:"member",status:"active"}),/เจ้าของ/);
      await assert.rejects(service.setTenantMember(owner2,{tenantId:first.tenantId,identity:owner1,role:"member",status:"removed"}),/เจ้าของ/);
    });
    await t.test("company roles differ while tenant ownership grants no implicit company data",async()=>{
      await service.setTenantMember(owner1,{tenantId:first.tenantId,identity:owner2,role:"owner",status:"active"});
      await assert.rejects(service.company(owner2,first.companyId),/ไม่มีสิทธิ์/);
      await service.setTenantMember(owner1,{tenantId:first.tenantId,identity:owner2,role:"member",status:"active"});
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:"admin",active:true});
      assert.equal((await service.company(owner2,second.companyId)).role,"admin");
      assert.equal((await service.dashboard(owner2)).tenants.find(t=>t.id===first.tenantId)?.role,"member");
    });
    await t.test("company admins can manage their company but cannot create companies in the tenant",async()=>{
      await assert.rejects(service.createCompany(owner2,{tenantId:first.tenantId,code:"NO",name:"No"}),/ไม่มีสิทธิ์/);
      const invite=await service.invite(owner2,{tenantId:first.tenantId,companyId:added.companyId,username:"future-member",role:"editor"});
      await service.revokeInvite(owner2,invite.id);
      await assert.rejects(service.invite(owner2,{tenantId:first.tenantId,companyId:first.companyId,username:"future-member",role:"admin"}),/ไม่มีสิทธิ์/);
      assert.ok((await service.dashboard(owner2)).managedCompanies.some(c=>c.id===added.companyId));
    });
    await t.test("viewer downgrade clears approval flags; suspension revokes every company",async()=>{
      await query("UPDATE memberships SET can_review=true,can_approve=true WHERE company_id=$1 AND identity=$2",[added.companyId,owner2]);
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:"viewer",active:true});
      const member=await service.company(owner2,added.companyId);assert.equal(member.can_approve,false);assert.equal(member.can_review,false);
      await service.setTenantMember(owner1,{tenantId:first.tenantId,identity:owner2,role:"member",status:"suspended"});
      await assert.rejects(service.company(owner2,added.companyId),/ไม่มีสิทธิ์/);
      assert.ok(!(await service.companies(owner2)).some(c=>c.tenant_id===first.tenantId));
      await service.setTenantMember(owner1,{tenantId:first.tenantId,identity:owner2,role:"member",status:"active"});
    });
    await t.test("revoked inviters and suspended members cannot gain access via old invitations",async()=>{
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:"admin",active:true});
      const invite=await service.invite(owner2,{tenantId:first.tenantId,companyId:added.companyId,username:"tenant-owner-one",role:"viewer"});
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:"viewer",active:false});
      await assert.rejects(service.acceptInvite(owner1,invite.token),/ไม่มีสิทธิ์/);
      const restore=await service.invite(owner1,{tenantId:first.tenantId,companyId:added.companyId,username:"tenant-owner-two",role:"viewer"});
      await assert.rejects(service.acceptInvite(owner2,restore.token),/ระงับ/);
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:"viewer",active:true});
    });
    await t.test("real receipt services isolate documents and keep new-company buyer/print identity",async()=>{
      const receipts=await import('../lib/receipts');
      const a={id:owner1,company:first.companyId,role:'admin' as const};
      const b={id:owner2,company:second.companyId,role:'admin' as const};
      const raw={supplierId:'101',buyer:'Caller provided name',date:'2026-12-11',reference:'',notes:'',warehouse:'',po:'',vatMode:'none',discount:'0',items:[{productId:'201',quantity:'1',price:'8.50'}]};
      const doc=await receipts.save(a,raw);
      assert.equal(doc.body.buyer,'Owner One');assert.equal(doc.body.companyName,'Company One');
      assert.equal((await receipts.list(a,'','')).length,1);
      assert.equal((await receipts.list(b,'','')).length,0);
      await assert.rejects(receipts.read(b,doc.id),/ไม่พบ/);
      await assert.rejects(receipts.save({id:owner2,company:added.companyId,role:'viewer'},raw),/ไม่มีสิทธิ์/);
      await query("UPDATE tenant_memberships SET status='suspended' WHERE tenant_id=$1 AND identity=$2",[first.tenantId,owner1]);
      await assert.rejects(receipts.list(a,'',''),/เพิกถอน/);
      await query("UPDATE tenant_memberships SET status='active' WHERE tenant_id=$1 AND identity=$2",[first.tenantId,owner1]);
      const {paymentCapabilities}=await import('../lib/payments/model');
      const capabilities=paymentCapabilities({createdBy:owner2,status:'draft'} as import('../lib/payments/model').Payment,{id:owner2,role:'viewer'});
      assert.equal(capabilities.canCancel,false);assert.equal(capabilities.canEdit,false);
    });
    await t.test("queued submission stores the global password session for a company outside the home company",async()=>{
      const receipts=await import('../lib/receipts');
      const {enqueueSubmission}=await import('../lib/submission-queue');
      const {submissionHash}=await import('../lib/review-policy');
      const a={id:owner1,company:added.companyId,role:'admin' as const};
      const raw={supplierId:'101',buyer:'fixture',date:'2026-12-11',reference:'',notes:'',warehouse:'',po:'',vatMode:'none',discount:'0',bank:{name:'Test bank',accountName:'Example',accountNumber:'0012345678',branch:''},items:[{productId:'201',quantity:'1',price:'8.50'}]};
      const original=await receipts.save(a,raw);
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:'sender',active:true});
      await query("UPDATE receiving_documents SET mode='live',status='approved',body=jsonb_set(body,'{catalogEnvironment}','\"production\"') WHERE id=$1",[original.id]);
      await query("UPDATE memberships SET can_approve=true WHERE company_id=$1 AND identity=$2",[added.companyId,owner1]);
      const document=(await query('SELECT * FROM receiving_documents WHERE id=$1',[original.id])).rows[0];
      await query("INSERT INTO draft_reviews(id,document_id,company_id,environment,draft_version,request_hash,requested_by,status,decided_by,decided_at,approved_version) VALUES($1,$2,$3,'production',$4,$5,$6,'approved',$6,now(),$4)",[randomUUID(),original.id,added.companyId,original.version,submissionHash(document as import('../lib/model').Receipt),owner1]);
      Object.assign(process.env,{FLOW_MODE:'live',FLOW_ENVIRONMENT:'production'});
      await enqueueSubmission({id:owner2,company:added.companyId,role:'sender'},original.id,original.version,'production');
      const queued=(await query('SELECT session_version,company_id FROM submission_jobs WHERE document_id=$1',[original.id])).rows[0];
      assert.equal(queued.session_version,1);assert.equal(queued.company_id,added.companyId);
      assert.notEqual((await query('SELECT company_id FROM password_accounts WHERE identity=$1',[owner2])).rows[0].company_id,queued.company_id);
      Object.assign(process.env,{FLOW_MODE:'mock',FLOW_ENVIRONMENT:'sandbox'});
      await service.setCompanyMember(owner1,{tenantId:first.tenantId,companyId:added.companyId,identity:owner2,role:'viewer',active:true});
    });
    await t.test("company Flow credentials are encrypted and never inherit another company's connection",async()=>{
      Object.assign(process.env,{FLOW_MODE:"live",FLOW_ENVIRONMENT:"sandbox",FLOW_BASE_URL:"https://openapi.flowaccount.com/test",FLOW_API_APPROVED:"true",FLOW_CLIENT_ID:"legacy-fixture",FLOW_CLIENT_SECRET:"legacy-fixture-secret",FLOW_PRODUCTION_READ_APPROVED:"true",FLOW_PRODUCTION_SUBMISSION_ENABLED:"true",FLOW_SANDBOX_WRITE_APPROVED:"true"});
      await assert.rejects(loadCompanyFlowEnvironment(added.companyId,process.env,pool),/FlowAccount/);
      await assert.rejects(loadCompanyFlowEnvironment(added.companyId,{...process.env,APP_COMPANY_ID:added.companyId,CK_LEGACY_COMPANY_ID:'legacy'},pool),/FlowAccount/);
      await query("UPDATE receiving_documents SET mode='live',status='approved',body=jsonb_set(body,'{catalogEnvironment}','\"sandbox\"') WHERE company_id=$1",[first.companyId]);
      await saveCompanyFlow(owner1,{companyId:first.companyId,environment:"sandbox",clientId:"fixture-one",clientSecret:"fixture-secret-one",allowSubmission:false},pool);
      assert.equal((await query("SELECT status FROM receiving_documents WHERE company_id=$1",[first.companyId])).rows[0].status,'draft');
      await query("UPDATE receiving_documents SET status='unknown' WHERE company_id=$1",[first.companyId]);
      await assert.rejects(saveCompanyFlow(owner1,{companyId:first.companyId,environment:'sandbox',clientId:'replacement',clientSecret:'replacement'},pool),/งานส่งค้าง/);
      await query("UPDATE receiving_documents SET status='draft' WHERE company_id=$1",[first.companyId]);
      await saveCompanyFlow(owner2,{companyId:second.companyId,environment:"sandbox",clientId:"fixture-two",clientSecret:"fixture-secret-two",allowSubmission:false},pool);
      const one=await loadCompanyFlowEnvironment(first.companyId,process.env,pool),two=await loadCompanyFlowEnvironment(second.companyId,process.env,pool);
      assert.equal(one.FLOW_CLIENT_ID,"fixture-one");assert.equal(two.FLOW_CLIENT_ID,"fixture-two");
      assert.equal(one.FLOW_SANDBOX_WRITE_APPROVED,"false");
      const stored=String((await query("SELECT credentials_ciphertext FROM company_flow_connections WHERE company_id=$1",[first.companyId])).rows[0].credentials_ciphertext);
      assert.ok(!stored.includes("fixture-one")&&!stored.includes("fixture-secret-one"));
      assert.throws(()=>decryptCompanyFlow(stored,second.companyId,"sandbox",process.env),/อ่านการเชื่อมต่อ/);
      const encrypted=encryptCompanyFlow({clientId:"one",clientSecret:"secret"},first.companyId,"sandbox",process.env);
      assert.throws(()=>decryptCompanyFlow(encrypted,first.companyId,"production",process.env),/อ่านการเชื่อมต่อ/);
      await assert.rejects(saveCompanyFlow(owner2,{companyId:added.companyId,environment:"sandbox",clientId:"no",clientSecret:"no"},pool),/ผู้ดูแล/);
      const dashboard=JSON.stringify(await service.dashboard(owner1));assert.ok(!dashboard.includes("credentials_ciphertext")&&!dashboard.includes("fixture-secret"));
    });
    await t.test("settings metadata is scoped, separates environments and never returns credentials",async()=>{
      const status=await getCompanyFlowStatus(owner1,first.companyId,pool);
      assert.equal(status.companyName,"Company One");
      assert.equal(status.activeEnvironment,"sandbox");
      assert.equal(status.connections.sandbox.source,"database");
      assert.equal(status.connections.sandbox.allowSubmission,false);
      assert.equal(status.connections.production.source,"none");
      const serialized=JSON.stringify(status);
      assert.ok(!serialized.includes("fixture-one")&&!serialized.includes("fixture-secret")&&!serialized.includes("ciphertext"));
      await assert.rejects(getCompanyFlowStatus(owner2,first.companyId,pool),/ผู้ดูแล/);
      await assert.rejects(getCompanyFlowStatus(owner2,added.companyId,pool),/ผู้ดูแล/);
      const legacy=await getCompanyFlowStatus("legacy-owner","legacy",pool);
      assert.equal(legacy.connections.sandbox.source,"server");
      assert.equal((await getCompanyFlowStatus(owner1,added.companyId,pool)).connections.sandbox.source,"none");
      await saveCompanyFlow(owner1,{companyId:first.companyId,environment:"production",clientId:"production-fixture",clientSecret:"production-fixture-secret",allowSubmission:true},pool);
      const updated=await getCompanyFlowStatus(owner1,first.companyId,pool);
      assert.equal(updated.connections.production.source,"database");
      assert.equal(updated.connections.production.allowSubmission,true);
      assert.equal(updated.connections.sandbox.allowSubmission,false);
      assert.equal(updated.activeEnvironment,"production");
      assert.equal((await loadCompanyFlowEnvironment(first.companyId,process.env,pool)).FLOW_PRODUCTION_CLIENT_ID,"production-fixture");
    });
    await t.test("selection switches actual URLs, credentials and receipt/payment scopes per company; failed validation preserves the old connection",async()=>{
      const {loadCompanyFlowScope}=await import('../lib/flowaccount/company-scope');
      const {paymentScope}=await import('../lib/payments/service');
      const receipts=await import('../lib/receipts');
      const {submissionEnabled}=await import('../lib/flowaccount/config');
      Object.assign(process.env,{FLOW_ENVIRONMENT:'production',FLOW_BASE_URL:'https://openapi.flowaccount.com/v1',FLOW_PRODUCTION_CLIENT_ID:'legacy-production',FLOW_PRODUCTION_CLIENT_SECRET:'legacy-production-secret'});
      const before=await query('SELECT credentials_ciphertext FROM company_flow_connections WHERE company_id=$1 AND environment=$2',[first.companyId,'sandbox']);
      await saveCompanyFlow(owner1,{companyId:first.companyId,environment:'sandbox',allowSubmission:true},pool);
      const one=await loadCompanyFlowEnvironment(first.companyId,process.env,pool);
      assert.equal(one.FLOW_ENVIRONMENT,'sandbox');assert.equal(one.FLOW_BASE_URL,'https://openapi.flowaccount.com/test');assert.equal(one.FLOW_CLIENT_ID,'fixture-one');assert.equal(submissionEnabled(one),true);
      assert.equal((await loadCompanyFlowScope('legacy',process.env,pool)).FLOW_ENVIRONMENT,'production');
      assert.equal((await loadCompanyFlowEnvironment(second.companyId,process.env,pool)).FLOW_CLIENT_ID,'fixture-two');
      assert.equal(process.env.FLOW_ENVIRONMENT,'production');
      assert.deepEqual(await paymentScope(first.companyId,pool),{mode:'live',environment:'sandbox'});
      assert.equal((await getCompanyFlowStatus(owner1,first.companyId,pool)).activeEnvironment,'sandbox');
      assert.equal((await query('SELECT credentials_ciphertext FROM company_flow_connections WHERE company_id=$1 AND environment=$2',[first.companyId,'sandbox'])).rows[0].credentials_ciphertext,before.rows[0].credentials_ciphertext);
      const a={id:owner1,company:first.companyId,role:'admin' as const};
      const existing=(await receipts.list(a,'',''));
      assert.ok(existing.length>0);assert.ok(existing.every(d=>d.body.catalogEnvironment==='sandbox'));
      const cached={suppliers:[existing[0].body.supplier],products:existing[0].body.items.map((i:import('../lib/model').Snapshot['items'][number])=>i.product)};
      for(const selected of ['sandbox','production'])await query("INSERT INTO master_cache(company_id,mode,kind,data) VALUES($1,'live',$2,$3) ON CONFLICT(company_id,mode,kind) DO UPDATE SET data=$3",[first.companyId,'catalog:'+selected,JSON.stringify(selected==='sandbox'?cached:{suppliers:[],products:[]})]);
      assert.equal((await receipts.masters(a)).suppliers.length,1);
      const draft=await receipts.save(a,{...existing[0].body,reference:'',bank:{name:'Synthetic bank',accountName:'Synthetic recipient',accountNumber:'0012345678',branch:''}});
      assert.equal(draft.body.catalogEnvironment,'sandbox');
      const {submissionProblem}=await import('../lib/flowaccount/submission-policy');
      assert.equal(submissionProblem('admin',draft.body,'sandbox',one),null);
      assert.match(submissionProblem('admin',draft.body,'production',one)||'',/environment/);
      const otherDoc=await query("INSERT INTO receiving_documents(id,company_id,mode,body,totals,subtotal,vat,total,created_by,updated_by) SELECT $2,company_id,mode,jsonb_set(body,'{catalogEnvironment}','\"production\"'),totals,subtotal,vat,total,created_by,updated_by FROM receiving_documents WHERE id=$1 RETURNING id",[existing[0].id,randomUUID()]);
      assert.ok(!(await receipts.list(a,'','')).some(d=>d.id===otherDoc.rows[0].id));
      await assert.rejects(receipts.read(a,otherDoc.rows[0].id),/ไม่พบเอกสาร/);
      const savedFetch=globalThis.fetch;
      globalThis.fetch=async()=>Response.json({error:'invalid_client'});
      try {await assert.rejects(saveCompanyFlow(owner1,{companyId:first.companyId,environment:'production',clientId:'invalid',clientSecret:'invalid',allowSubmission:true},pool),/เชื่อมต่อ FlowAccount ไม่สำเร็จ/);}finally{globalThis.fetch=savedFetch;}
      assert.equal((await getCompanyFlowStatus(owner1,first.companyId,pool)).activeEnvironment,'sandbox');
      assert.equal((await query('SELECT credentials_ciphertext FROM company_flow_connections WHERE company_id=$1 AND environment=$2',[first.companyId,'sandbox'])).rows[0].credentials_ciphertext,before.rows[0].credentials_ciphertext);
      await assert.rejects(saveCompanyFlow(owner1,{companyId:first.companyId,environment:'sandbox',clientId:'incomplete'},pool),/ครบทั้งสอง/);
      await saveCompanyFlow(owner1,{companyId:first.companyId,environment:'production',allowSubmission:true},pool);
      assert.equal((await loadCompanyFlowEnvironment(first.companyId,process.env,pool)).FLOW_BASE_URL,'https://openapi.flowaccount.com/v1');
      assert.ok((await receipts.list(a,'','')).every(d=>d.body.catalogEnvironment==='production'));
      await saveCompanyFlow(owner1,{companyId:first.companyId,environment:'sandbox',allowSubmission:false},pool);
      Object.assign(process.env,{FLOW_ENVIRONMENT:'sandbox',FLOW_BASE_URL:'https://openapi.flowaccount.com/test'});
    });
    await t.test("catalog access caches tokens by company credentials without cross-company reuse",async()=>{
      const tokens:string[]=[],authorizations:string[]=[];
      globalThis.fetch=async(input,options)=>{
        const url=String(input);assert.ok(url.startsWith("https://openapi.flowaccount.com/test/"));
        if(url.endsWith('/token')) {const id=new URLSearchParams(String(options?.body)).get('client_id')!;tokens.push(id);return Response.json({access_token:'token-'+id,token_type:'bearer',expires_in:3600});}
        const auth=new Headers(options?.headers).get('authorization')!;authorizations.push(auth);
        return Response.json({status:true,data:{currentPage:1,total:0,list:[]}});
      };
      const {catalogPage}=await import('../lib/flowaccount/client');
      await catalogPage('contacts',1,first.companyId);
      await catalogPage('contacts',1,second.companyId);
      await catalogPage('contacts',1,first.companyId);
      assert.deepEqual(tokens,['fixture-one','fixture-two']);
      assert.deepEqual(authorizations,['Bearer token-fixture-one','Bearer token-fixture-two','Bearer token-fixture-one']);
      const calls=tokens.length+authorizations.length;
      await assert.rejects(catalogPage('contacts',1,added.companyId),/FlowAccount/);
      assert.equal(tokens.length+authorizations.length,calls);
    });
    await t.test("tenant and identity suspension reject storage and integration access immediately",async()=>{
      await query("UPDATE tenants SET status='suspended' WHERE id=$1",[first.tenantId]);
      await assert.rejects(service.company(owner1,first.companyId),/ไม่มีสิทธิ์/);
      await assert.rejects(loadCompanyFlowEnvironment(first.companyId,process.env,pool),/ไม่พร้อม/);
      await query("UPDATE tenants SET status='active' WHERE id=$1",[first.tenantId]);
      await query("UPDATE profiles SET status='disabled' WHERE identity=$1",[owner2]);
      assert.equal((await service.companies(owner2)).length,0);
      await assert.rejects(service.company(owner2,second.companyId),/ไม่มีสิทธิ์/);
    });
    await t.test("signup quota persists across failed attempts",async()=>{
      const raw={username:'bad',password:'Synthetic-Password-2026!',displayName:'Bad',tenantName:'Bad',companyName:'Bad'};
      for(let i=0;i<5;i++) await assert.rejects(service.signup({...raw,username:'tenant-owner-one'},'same-fixture-ip'));
      await assert.rejects(service.signup(raw,'same-fixture-ip'),/บ่อยเกินไป/);
    });
  } finally {
    globalThis.fetch=previousFetch;globalDb.ckPool=oldPool;
    for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];
    Object.assign(process.env,previous);await memory.close();
  }
});
