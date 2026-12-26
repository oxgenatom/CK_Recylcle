import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import { register } from "node:module";
import { readFile,readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type {Pool} from "pg";
import {parseLineCommand,buildLineCommandMessages,shortBank} from "../lib/payments/line-command-message";
register("../scripts/server-cli-loader.mjs",import.meta.url);

test("commands use Bangkok's business day and strict names; pages retain the chosen date",()=>{
  const now=new Date("2026-12-11T18:00:00Z");
  assert.deepEqual(parseLineCommand({type:"message",message:{type:"text",text:" รายการโอนเงิน "}},now),{kind:"list",date:"2026-12-12",offset:0});
  assert.equal(parseLineCommand({type:"message",message:{type:"text",text:"สรุปรายการวันนี้"}},now)?.kind,"summary");
  assert.equal(parseLineCommand({type:"message",message:{type:"text",text:"รายการรอโอน"}},now)?.kind,"list");
  assert.equal(parseLineCommand({type:"message",message:{type:"text",text:"สรุปยอดรายวัน"}},now)?.kind,"summary");
  assert.equal(parseLineCommand({type:"message",message:{type:"text",text:"รายการที่ต้องโอน"}},now)?.kind,"list");
  assert.equal(parseLineCommand({type:"message",message:{type:"text",text:"รายการโอนเงินอะไรก็ได้"}},now),null);
  assert.equal(parseLineCommand({type:"postback",postback:{data:"ckpay:v1:list:2026-02-30:20"}}),null);
  assert.equal(parseLineCommand({type:"postback",postback:{data:"ckpay:v1:list:2026-12-12:1"}}),null);
  assert.deepEqual(parseLineCommand({type:"postback",postback:{data:"ckpay:v1:list:2026-12-12:20"}}),{kind:"list",date:"2026-12-12",offset:20});
  assert.equal(shortBank("ธนาคารกสิกรไทย"),"KBANK");
});

test("signed commands isolate company/day, authorize group members, deduplicate replies and disable per-bill pushes without affecting summaries",async t=>{
 const memory=await PGlite.create();const oldEnv={...process.env};const globals=globalThis as unknown as {ckPool?:Pool};const oldPool=globals.ckPool;const oldFetch=globalThis.fetch;
 for(const f of (await readdir("migrations")).filter(f=>f.endsWith(".sql")).sort())await memory.exec(await readFile("migrations/"+f,"utf8"));
 const query=async(sql:string,values?:any[])=>{const r=await memory.query<Record<string,any>>(sql,values);return {...r,rowCount:r.rows.length||r.affectedRows||0};};
 const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;globals.ckPool=pool;
 const group="C"+"1".repeat(32),user="U"+"2".repeat(32),secret="synthetic-secret";
 Object.assign(process.env,{APP_COMPANY_ID:"command-main",FLOW_MODE:"mock",FLOW_ENVIRONMENT:"sandbox",LINE_CHANNEL_SECRET:secret,LINE_CHANNEL_ACCESS_TOKEN:"synthetic-token",APP_BASE_URL:"https://example.com",DATABASE_URL:"postgres://postgres@127.0.0.1/mock",LINE_SETTINGS_ENCRYPTION_KEY:"",CK_MULTI_TENANT_ENABLED:"false",CK_DB_ENVIRONMENT:"staging"});
 await memory.exec("INSERT INTO companies(id,name) VALUES('command-main','Main'),('command-other','Other')");
 await query("INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id) VALUES('command-main','mock','mock',true,$1)",[group]);
 await memory.exec("INSERT INTO payment_summary_settings(company_id,mode,environment,enabled,send_time,updated_by) VALUES('command-main','mock','mock',true,'18:00','fixture')");
 async function seed(i:number,company="command-main",date="2026-12-12"){
  const id=randomUUID(),body={reference:`CK-20261212-${String(i).padStart(2,'0')}`,date,catalogEnvironment:"mock",supplier:{name:"ผู้รับ "+i},bank:{accountName:"ผู้รับ "+i,name:"ธนาคารกสิกรไทย",accountNumber:"0012345678",branch:""}};
  await query("INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,flow_id,flow_number,created_by,updated_by) VALUES($1::uuid,$2,'synced',1,$3,'{}',10.10,0,10.10,'mock',$1::uuid::text,$4,'fixture','fixture')",[id,company,JSON.stringify(body),'RI-'+i]);return id;
 }
 const id=await seed(1);for(let i=2;i<=25;i++)await seed(i);await seed(26,'command-other');await seed(27,'command-main','2026-12-11');
 const paymentId=randomUUID();await query("INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,source_document_id,source_document_version,source_snapshot,status,version) VALUES($1,'command-main','mock','mock','PAY-00000001','ผู้รับ 1','ธนาคารกสิกรไทย','0012345678',10.10,'fixture','fixture',$2,1,'{}','pending',2)",[paymentId,id]);
 const {readLineCommandReport,handleLineCommand,commandSourceAllowed}=await import("../lib/payments/line-commands");
 const command={kind:"list" as const,date:"2026-12-12",offset:0};
 const sent:{url:string;body:any}[]=[];let allowMember=true,networkError=false;
 const fetcher:typeof fetch=async(input,init)=>{const url=String(input);if(url.includes('/member/'))return Response.json(allowMember?{userId:user}:{message:"Not found"},{status:allowMember?200:404});assert.equal(url,"https://api.line.me/v2/bot/message/reply");sent.push({url,body:JSON.parse(String(init?.body))});if(networkError)throw Error("timeout");return Response.json({}, {headers:{'x-line-request-id':'synthetic-id'}});};globalThis.fetch=fetcher;
 try{
  await t.test("day report totals include all 25 bills and page without dropping items",async()=>{
    const report=await readLineCommandReport(pool,"command-main",process.env,command);assert.equal(report.count,25);assert.equal(report.total,"252.50");assert.equal(report.rows.length,20);assert.equal(report.paidCount,0);
    const messages=buildLineCommandMessages(command,report,"https://example.com");const json=JSON.stringify(messages);assert.ok(json.includes('clipboardText'));assert.ok(json.includes('0012345678'));assert.ok(json.includes('ckpay:v1:list:2026-12-12:20'));assert.ok(json.includes('CK-01'));assert.ok(Buffer.byteLength(json)<45000);
    const next=await readLineCommandReport(pool,"command-main",process.env,{...command,offset:20});assert.equal(next.rows.length,5);assert.equal(new Set([...report.rows,...next.rows].map(r=>r.id)).size,25);
  });
  await t.test("pending lists exclude cancelled and returned requests before totals and pagination, including after resubmission",async()=>{
    await query("BEGIN");
    try {
      const before=await readLineCommandReport(pool,"command-main",process.env,command);
      const summaryBefore=await readLineCommandReport(pool,"command-main",process.env,{...command,kind:"summary"});
      const excludedSources:string[]=[];
      const payments:Record<string,string>={};
      for(const [index,status] of ["cancelled","returned"].entries()) {
        const reference=`CK-20261212-0${index+2}`;
        const source=(await query("SELECT id FROM receiving_documents WHERE company_id='command-main' AND body->>'reference'=$1",[reference])).rows[0].id;
        excludedSources.push(source);
        const payment=randomUUID();payments[status]=payment;
        await query("INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,source_document_id,source_document_version,source_snapshot,status) VALUES($1,'command-main','mock','mock',$2,'Excluded linked','Test','0012345678',10.10,'fixture','fixture',$3,1,'{}',$4)",[payment,`PAY-STATUS-LINKED-${index}`,source,status]);
        await query("INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,status,created_at) VALUES($1,'command-main','mock','mock',$2,'Excluded standalone','Test','0012345678',99.99,'fixture','fixture',$3,'2026-12-12T05:00:00Z')",[randomUUID(),`PAY-STATUS-STANDALONE-${index}`,status]);
      }
      const report=await readLineCommandReport(pool,"command-main",process.env,command);
      const next=await readLineCommandReport(pool,"command-main",process.env,{...command,offset:20});
      assert.equal(report.count,before.count-2);
      assert.equal(report.total,"232.30");assert.equal(report.pendingTotal,"232.30");
      assert.equal(report.rows.length,20);assert.equal(next.rows.length,3);
      assert.equal(next.count,report.count);assert.equal(next.total,report.total);
      const rows=[...report.rows,...next.rows];
      assert.equal(new Set(rows.map(row=>row.id)).size,23);
      assert.ok(rows.every(row=>!excludedSources.includes(row.id)));
      assert.ok(rows.some(row=>row.paymentId===paymentId));
      assert.ok(rows.some(row=>row.paymentId===null));
      const summary=await readLineCommandReport(pool,"command-main",process.env,{...command,kind:"summary"});
      assert.equal(summary.count,summaryBefore.count);assert.equal(summary.total,summaryBefore.total);
      assert.equal(summary.paidCount,summaryBefore.paidCount);
      assert.ok(summary.rows.some(row=>row.paymentId===payments.cancelled));
      assert.ok(summary.rows.some(row=>row.paymentId===payments.returned));

      await query("UPDATE payment_requests SET status='pending' WHERE id=$1",[payments.returned]);
      const resubmitted=await readLineCommandReport(pool,"command-main",process.env,command);
      assert.equal(resubmitted.count,24);assert.equal(resubmitted.total,"242.40");
      assert.ok(resubmitted.rows.some(row=>row.paymentId===payments.returned));
      assert.ok(resubmitted.rows.every(row=>row.paymentId!==payments.cancelled));

      await query("UPDATE payment_requests SET status='returned' WHERE id=$1",[payments.returned]);
      await query("UPDATE receiving_documents SET body=jsonb_set(body,'{date}','\"2026-12-14\"') WHERE id=ANY($1::uuid[])",[excludedSources]);
      const empty=await readLineCommandReport(pool,"command-main",process.env,{...command,date:"2026-12-14"});
      assert.equal(empty.count,0);assert.equal(Number(empty.total),0);assert.equal(empty.rows.length,0);
      assert.ok(JSON.stringify(buildLineCommandMessages({...command,date:"2026-12-14"},empty,"https://example.com")).includes("ไม่มีรายการรอโอน"));
    } finally { await query("ROLLBACK"); }
  });
  await t.test("approved group and its current members are allowed, unrelated chats denied",async()=>{
    assert.equal(await commandSourceAllowed({type:"group",groupId:group},group,'token',fetcher),true);
    assert.equal(await commandSourceAllowed({type:"group",groupId:"C"+'9'.repeat(32)},group,'token',fetcher),false);
    assert.equal(await commandSourceAllowed({type:"user",userId:user},group,'token',fetcher),true);allowMember=false;assert.equal(await commandSourceAllowed({type:"user",userId:user},group,'token',fetcher),false);allowMember=true;
  });
  await t.test("paid marks come from confirmed payments; standalone payments use Bangkok creation day",async()=>{
    const slip=randomUUID();await query("INSERT INTO payment_attachments(id,payment_id,company_id,type,original_name,mime,size,sha256,content,uploaded_by) VALUES($1,$2,'command-main','slip','fixture.png','image/png',8,'synthetic',$3,'fixture')",[slip,paymentId,Buffer.alloc(8)]);
    await query("UPDATE payment_requests SET status='paid',paid_by='fixture',paid_at=now(),confirmed_at=now(),slip_attachment_id=$2 WHERE id=$1",[paymentId,slip]);
    let report=await readLineCommandReport(pool,'command-main',process.env,command);assert.equal(report.count,24);assert.equal(report.total,'242.40');assert.equal(report.paidCount,0);assert.equal(Number(report.paidTotal),0);assert.equal(report.pendingTotal,'242.40');assert.ok(report.rows.every(row=>!row.paid));
    let summary=await readLineCommandReport(pool,'command-main',process.env,{...command,kind:'summary'});assert.equal(summary.count,25);assert.equal(summary.paidCount,1);assert.equal(summary.paidTotal,'10.10');assert.equal(summary.rows[0].paid,true);
    assert.equal(JSON.stringify(buildLineCommandMessages(command,report,'https://example.com')).includes('✓ โอนแล้ว'),false);
    assert.equal(JSON.stringify(buildLineCommandMessages({...command,kind:'summary'},summary,'https://example.com')).includes('✓ โอนแล้ว'),true);
    const standalone=randomUUID();await query("INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,status,created_at) VALUES($1,'command-main','mock','mock','PAY-00000002','Standalone','Test','0000000000',20.20,'fixture','fixture','pending','2026-12-11T18:00:00Z')",[standalone]);
    report=await readLineCommandReport(pool,'command-main',process.env,command);assert.equal(report.count,25);assert.equal(report.total,'262.60');assert.ok(report.rows.every(row=>!row.paid));
    summary=await readLineCommandReport(pool,'command-main',process.env,{...command,kind:'summary'});assert.equal(summary.count,26);assert.equal(summary.total,'272.70');
    const empty=await readLineCommandReport(pool,'command-main',process.env,{...command,date:'2026-12-10'});assert.equal(empty.count,0);assert.ok(JSON.stringify(buildLineCommandMessages({...command,date:'2026-12-10'},empty,'https://example.com')).includes('ไม่มีรายการรอโอน'));
  });
  await t.test("a single-use reply is awaited, audited and never replaced with a push",async()=>{
    const event={webhookEventId:'command-event-1',replyToken:'synthetic-reply',timestamp:Date.now(),source:{type:'group',groupId:group}};
    await query('INSERT INTO payment_line_webhook_events(event_id) VALUES($1)',[event.webhookEventId]);
    await handleLineCommand(pool,'command-main',process.env,event,command,fetcher);await handleLineCommand(pool,'command-main',process.env,event,command,fetcher);
    assert.equal(sent.length,1);assert.equal(sent[0].body.replyToken,'synthetic-reply');assert.equal((await query('SELECT state FROM payment_line_command_replies WHERE event_id=$1',[event.webhookEventId])).rows[0].state,'accepted');
    const unknown={...event,webhookEventId:'denied',source:{type:'group',groupId:'C'+'9'.repeat(32)}};await query('INSERT INTO payment_line_webhook_events(event_id) VALUES($1)',[unknown.webhookEventId]);await handleLineCommand(pool,'command-main',process.env,unknown,command,fetcher);assert.equal(sent[1].body.messages[0].type,'text');assert.equal(JSON.stringify(sent[1]).includes('0012345678'),false);
  });
  await t.test("uncertain reply is not duplicated and expired tokens are never used",async()=>{
    const event={webhookEventId:'uncertain',replyToken:'uncertain-token',timestamp:Date.now(),source:{type:'group',groupId:group}};await query('INSERT INTO payment_line_webhook_events(event_id) VALUES($1)',[event.webhookEventId]);networkError=true;await handleLineCommand(pool,'command-main',process.env,event,command,fetcher);networkError=false;
    assert.equal((await query('SELECT state FROM payment_line_command_replies WHERE event_id=$1',[event.webhookEventId])).rows[0].state,'uncertain');const n=sent.length;await handleLineCommand(pool,'command-main',process.env,event,command,fetcher);await handleLineCommand(pool,'command-main',process.env,{...event,webhookEventId:'expired',timestamp:Date.now()-60000},command,fetcher);assert.equal(sent.length,n);
  });
  await t.test("webhook rejects bad signatures and handles command event redelivery once",async()=>{
    const {POST}=await import('../app/api/line/webhook/route');const event={webhookEventId:'webhook-command',type:'message',message:{type:'text',text:'รายการโอนเงิน'},replyToken:'webhook-test-token',timestamp:Date.now(),source:{type:'group',groupId:group}};const raw=JSON.stringify({events:[event]});const n=sent.length;
    assert.equal((await POST(new Request('https://example.com/api/line/webhook',{method:'POST',body:raw,headers:{'x-line-signature':'invalid'}}))).status,401);
    const signature=createHmac('sha256',secret).update(raw).digest('base64');for(let i=0;i<2;i++)assert.equal((await POST(new Request('https://example.com/api/line/webhook',{method:'POST',body:raw,headers:{'x-line-signature':signature}}))).status,200);assert.equal(sent.length,n+1);
  });
  await t.test("database guard disables even old-worker per-payment jobs, leaves daily summary enabled",async()=>{
    await query("UPDATE payment_line_settings SET per_payment_enabled=false WHERE company_id='command-main'");
    await query("INSERT INTO payment_outbox(id,payment_id,company_id,mode,environment,payment_version,event_type,retry_key,payload,state) VALUES($1,$2,'command-main','mock','mock',2,'submitted',$3,'{}','queued')",[randomUUID(),paymentId,randomUUID()]);
    let row=(await query('SELECT state,last_error_code FROM payment_outbox WHERE payment_id=$1',[paymentId])).rows[0];assert.equal(row.state,'disabled');assert.equal(row.last_error_code,'per_payment_notifications_disabled');
    await query("UPDATE payment_outbox SET state='retry' WHERE payment_id=$1",[paymentId]);row=(await query('SELECT state FROM payment_outbox WHERE payment_id=$1',[paymentId])).rows[0];assert.equal(row.state,'disabled');assert.equal((await query("SELECT enabled FROM payment_summary_settings WHERE company_id='command-main'")).rows[0].enabled,true);
  });
  await t.test("multi-tenant signed webhook uses the same company-scoped key for event storage and reply deduplication",async()=>{
    process.env.CK_MULTI_TENANT_ENABLED='true';
    try{
      const {POST}=await import('../app/api/line/webhook/route');const event={webhookEventId:'tenant-command',type:'message',message:{type:'text',text:'รายการโอนเงิน'},replyToken:'synthetic-tenant-reply',timestamp:Date.now(),source:{type:'group',groupId:group}};const raw=JSON.stringify({events:[event]});const signature=createHmac('sha256',secret).update(raw).digest('base64');const n=sent.length;
      for(let i=0;i<2;i++)assert.equal((await POST(new Request('https://example.com/api/line/webhook',{method:'POST',body:raw,headers:{'x-line-signature':signature}}))).status,200);
      assert.equal(sent.length,n+1);
      const row=(await query('SELECT event_id,state FROM payment_line_command_replies WHERE event_id=$1',['command-main:'+event.webhookEventId])).rows[0];assert.equal(row.state,'accepted');
      assert.equal((await query('SELECT 1 FROM payment_line_command_replies WHERE event_id=$1',[event.webhookEventId])).rowCount,0);
    }finally{process.env.CK_MULTI_TENANT_ENABLED='false';}
  });
 }finally{globalThis.fetch=oldFetch;globals.ckPool=oldPool;for(const k of Object.keys(process.env))if(!(k in oldEnv))delete process.env[k];Object.assign(process.env,oldEnv);await memory.close();}
});
