import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import {randomBytes,createHmac} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
register('../scripts/server-cli-loader.mjs',import.meta.url);

test('switching FlowAccount preserves only the same company LINE connection and both rich-menu names reply in the selected data environment',async()=>{
 const memory=await PGlite.create(),oldEnv={...process.env},oldFetch=globalThis.fetch;
 const globals=globalThis as unknown as {ckPool?:Pool},oldPool=globals.ckPool;
 const query=async(sql:string,values:unknown[]=[])=>{const r=await memory.query<Record<string,any>>(sql,values);return{...r,rowCount:r.rows.length||r.affectedRows||0};};
 const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
 const secret='synthetic-company-secret',group='C'+'4'.repeat(32);
 const env={CK_MULTI_TENANT_ENABLED:'true',APP_COMPANY_ID:'line-other',FLOW_MODE:'live',FLOW_ENVIRONMENT:'production',FLOW_BASE_URL:'https://openapi.flowaccount.com/v1',CK_INTEGRATION_ENCRYPTION_KEY:randomBytes(32).toString('base64'),LINE_SETTINGS_ENCRYPTION_KEY:randomBytes(32).toString('base64'),LINE_CHANNEL_ACCESS_TOKEN:'forbidden-other-company-token',LINE_CHANNEL_SECRET:'forbidden-other-company-secret',APP_BASE_URL:'https://example.com',DATABASE_URL:'postgres://postgres@127.0.0.1/mock',CK_DB_ENVIRONMENT:'staging'};
 Object.assign(process.env,env);globals.ckPool=pool;
 try {
  for(const f of(await readdir('migrations')).filter(f=>f.endsWith('.sql')).sort())await memory.exec(await readFile('migrations/'+f,'utf8'));
  await memory.exec("INSERT INTO companies(id,name) VALUES('line-main','Main'),('line-other','Other');INSERT INTO profiles(identity) VALUES('line-owner');INSERT INTO memberships(identity,company_id,role) VALUES('line-owner','line-main','admin')");
  const {saveLineCredentials,inheritCompanyLineConfiguration,loadLineEnvironment}=await import('../lib/payments/line-settings');
  await saveLineCredentials(pool,{id:'line-owner',company:'line-main',role:'admin'},{accessToken:'synthetic-main-token',channelSecret:secret,appBaseUrl:'https://example.com'},env);
  await query("UPDATE payment_line_settings SET enabled=true,approved_group_id=$1 WHERE company_id='line-main' AND environment='production'",[group]);
  await query("INSERT INTO payment_line_groups(company_id,mode,environment,group_id) VALUES('line-main','live','production',$1)",[group]);
  await query("INSERT INTO payment_summary_settings(company_id,mode,environment,enabled,send_time,updated_by) VALUES('line-main','live','production',true,'18:30','line-owner')");
  const source=(await query("SELECT * FROM payment_line_credentials WHERE company_id='line-main' AND environment='production'")).rows[0];
  globalThis.fetch=async(input)=>{assert.equal(String(input),'https://openapi.flowaccount.com/test/token');return Response.json({access_token:'synthetic-flow-token',token_type:'Bearer',expires_in:3600});};
  const {saveCompanyFlow}=await import('../lib/company-flow');
  await saveCompanyFlow('line-owner',{companyId:'line-main',environment:'sandbox',clientId:'synthetic-flow-client',clientSecret:'synthetic-flow-secret',allowSubmission:false},pool,env);
  assert.equal((await query("SELECT detail FROM tenant_audit_events WHERE company_id='line-main' AND action='company.flow.updated'")).rows[0].detail.lineConnectionInherited,true);
  const target=(await query("SELECT * FROM payment_line_credentials WHERE company_id='line-main' AND environment='sandbox'")).rows[0];
  assert.notEqual(target.access_token_ciphertext,source.access_token_ciphertext);assert.notEqual(target.channel_secret_ciphertext,source.channel_secret_ciphertext);
  const effective=await loadLineEnvironment(pool,'line-main',env);
  assert.equal(effective.LINE_CHANNEL_ACCESS_TOKEN,'synthetic-main-token');assert.equal(effective.LINE_CHANNEL_SECRET,secret);assert.equal(effective.FLOW_ENVIRONMENT,'sandbox');
  assert.equal((await loadLineEnvironment(pool,'line-other',{...env,CK_LEGACY_COMPANY_ID:'not-legacy'})).LINE_CHANNEL_ACCESS_TOKEN,undefined);
  assert.equal((await inheritCompanyLineConfiguration(pool,'line-other','sandbox',env)).copied,false);
  assert.equal((await query("SELECT count(*)::int AS n FROM payment_summary_settings WHERE environment='sandbox'")).rows[0].n,0);
  const sent:Record<string,any>[]=[];
  globalThis.fetch=async(input,init)=>{assert.equal(String(input),'https://api.line.me/v2/bot/message/reply');assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic-main-token');sent.push(JSON.parse(String(init?.body)));return Response.json({});};
  const {POST}=await import('../app/api/line/webhook/route');
  for(const text of ['สรุปยอดรายวัน','รายการที่ต้องโอน']){
   const event={webhookEventId:'menu-'+sent.length,type:'message',message:{type:'text',text},replyToken:'synthetic-only',timestamp:Date.now(),source:{type:'group',groupId:group}};
   const raw=JSON.stringify({events:[event]}),signature=createHmac('sha256',secret).update(raw).digest('base64');
   const response=await POST(new Request('https://example.com/api/line/webhook?company=line-main',{method:'POST',body:raw,headers:{'x-line-signature':signature}}));assert.equal(response.status,200);
  }
  assert.equal(sent.length,2);assert.ok(sent.every(s=>s.messages[0].altText.includes('0 รายการ')));
  const replies=(await query("SELECT environment,state FROM payment_line_command_replies WHERE company_id='line-main'")).rows;
  assert.equal(replies.length,2);assert.ok(replies.every(r=>r.environment==='sandbox'&&r.state==='accepted'));
  await query("UPDATE payment_line_settings SET enabled=false WHERE company_id='line-main' AND environment='sandbox'");
  assert.equal((await inheritCompanyLineConfiguration(pool,'line-main','sandbox',env)).copied,false);
  assert.equal((await query("SELECT enabled FROM payment_line_settings WHERE company_id='line-main' AND environment='sandbox'")).rows[0].enabled,false);
 }finally{globalThis.fetch=oldFetch;globals.ckPool=oldPool;for(const k of Object.keys(process.env))if(!(k in oldEnv))delete process.env[k];Object.assign(process.env,oldEnv);await memory.close();}
});
