import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomBytes } from "node:crypto";
import { readFile,readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import type { SmtpFactory } from "../lib/password-reset-mail";
register("../scripts/server-cli-loader.mjs",import.meta.url);
const {canManageSystemMail,systemMailStatus,loadSystemMailConfig,saveSystemMail,testSystemMail}=await import("../lib/system-mail-settings");
const {sendRecoveryMail}=await import("../lib/password-reset-mail");
test("global SMTP settings enforce operator boundaries, encrypted storage, verified TLS and secret-free status",async t=>{
  const memory=await PGlite.create(),previous={...process.env};
  const query=async(sql:string,values:unknown[]=[])=>{const result=await memory.query<Record<string,any>>(sql,values);return {...result,rowCount:result.rows.length||result.affectedRows};};
  const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
  const globalDb=globalThis as unknown as {ckPool?:Pool},oldPool=globalDb.ckPool;globalDb.ckPool=pool;
  const owner="password|system-owner",tenantAdmin="password|tenant-admin";
  const env={NEXTAUTH_URL:"https://ck.example.test",NEXTAUTH_SECRET:randomBytes(32).toString("hex"),CK_SYSTEM_MAIL_ADMIN_IDS:owner,CK_INTEGRATION_ENCRYPTION_KEY:randomBytes(32).toString("base64")};
  let sends=0,verifications=0,closes=0,lastMail:Record<string,any>|undefined;
  const factory:SmtpFactory=options=>{
    assert.equal(options.host,"smtp.gmail.com");assert.equal(options.tls.rejectUnauthorized,true);
    assert.equal(options.secure,options.port===465);assert.equal(options.requireTLS,options.port===587);
    return {async verify(){verifications++;return true;},async sendMail(mail){sends++;lastMail=mail;return {accepted:mail.envelope.to,rejected:[]};},close(){closes++;}};
  };
  const raw={baseUrl:env.NEXTAUTH_URL,host:"smtp.gmail.com",port:587,encryption:"starttls",user:"sender@example.test",password:"abcd efgh ijkl mnop",displayName:"CK System",fromEmail:"sender@example.test",version:0};
  try {
    for(const file of (await readdir("migrations")).filter(file=>file.endsWith(".sql")).sort())await memory.exec(await readFile("migrations/"+file,"utf8"));
    await query("INSERT INTO profiles(identity) VALUES($1),($2)",[owner,tenantAdmin]);
    await t.test("company/tenant admin status never grants global SMTP access",async()=>{
      assert.equal(canManageSystemMail(tenantAdmin,env),false);assert.equal(canManageSystemMail(owner,env),true);
      await assert.rejects(systemMailStatus(tenantAdmin,pool,env),/ผู้ดูแลระบบหลัก/);
      await assert.rejects(saveSystemMail(tenantAdmin,raw,pool,env,factory),/ผู้ดูแลระบบหลัก/);
      await assert.rejects(testSystemMail(tenantAdmin,{...raw,testRecipient:"self@example.test"},pool,env,factory),/ผู้ดูแลระบบหลัก/);
      assert.equal(verifications,0);assert.equal(sends,0);
    });
    await t.test("unconfigured status gives safe defaults and no secret fields",async()=>{
      const status=await systemMailStatus(owner,pool,env);assert.equal(status.source,"none");assert.equal(status.port,587);assert.equal(status.passwordConfigured,false);
      assert.equal("password" in status,false);assert.equal("password_ciphertext" in status,false);
    });
    await t.test("host, encryption, sender and canonical URL are validated before connecting",async()=>{
      for(const invalid of [{host:"127.0.0.1"},{host:"attacker.example.test"},{port:25},{port:465},{baseUrl:"https://attacker.example.test"},{fromEmail:"other@example.test"},{password:"short"},{displayName:"Name\r\nInjected: value"}])
        await assert.rejects(saveSystemMail(owner,{...raw,...invalid},pool,env,factory));
      assert.equal(verifications,0);
      await assert.rejects(saveSystemMail(owner,raw,pool,{...env,CK_INTEGRATION_ENCRYPTION_KEY:""},factory),/ยังไม่พร้อม/);assert.equal(verifications,0);
    });
    await t.test("save verifies SMTP and persists only authenticated encryption; status never decrypts or returns it",async()=>{
      const status=await saveSystemMail(owner,raw,pool,env,factory);
      assert.equal(status.version,1);assert.equal(status.source,"database");assert.equal(status.passwordConfigured,true);
      assert.equal(verifications,1);assert.equal(sends,0);assert.equal(closes,1);
      const row=(await query("SELECT * FROM system_mail_settings")).rows[0];
      assert.match(row.password_ciphertext,/^v1\./);assert.ok(!JSON.stringify(row).includes("abcdefghijklmnop"));
      assert.ok(!JSON.stringify(status).includes(row.password_ciphertext));assert.equal("password" in status,false);
      const loaded=await loadSystemMailConfig(pool,env);assert.equal(loaded.password,"abcdefghijklmnop");assert.equal(loaded.port,587);assert.equal(loaded.displayName,"CK System");
    });
    await t.test("empty password preserves the saved secret; stale versions cannot overwrite another admin save",async()=>{
      const status=await saveSystemMail(owner,{...raw,password:"",version:1,displayName:"Updated name",port:465,encryption:"tls"},pool,env,factory);
      assert.equal(status.version,2);assert.equal((await loadSystemMailConfig(pool,env)).password,"abcdefghijklmnop");
      await assert.rejects(saveSystemMail(owner,{...raw,password:"",version:1},pool,env,factory),/เปลี่ยนแล้ว/);
      await assert.rejects(saveSystemMail(owner,{...raw,user:"new@example.test",fromEmail:"new@example.test",password:"",version:2},pool,env,factory),/App Password/);
    });
    await t.test("tampered ciphertext and mismatched identities fail closed",async()=>{
      const row=(await query("SELECT * FROM system_mail_settings")).rows[0];
      await query("UPDATE system_mail_settings SET password_ciphertext=$1",[row.password_ciphertext.slice(0,-2)+"XX"]);
      await assert.rejects(loadSystemMailConfig(pool,env),/อ่านการตั้งค่า/);
      await query("UPDATE system_mail_settings SET password_ciphertext=$1,username='other@example.test',from_email='other@example.test'",[row.password_ciphertext]);
      await assert.rejects(loadSystemMailConfig(pool,env),/อ่านการตั้งค่า/);
      await query("UPDATE system_mail_settings SET username=$1,from_email=$1",[row.username]);
      assert.equal((await loadSystemMailConfig(pool,env)).password,"abcdefghijklmnop");
    });
    await t.test("failed verification leaves previous settings and ciphertext unchanged",async()=>{
      const before=(await query("SELECT * FROM system_mail_settings")).rows[0];
      const failing:SmtpFactory=()=>({async verify(){throw Error("secret-SMTP-response");},async sendMail(){return {};},close(){}});
      await assert.rejects(saveSystemMail(owner,{...raw,version:2},pool,env,failing),/เชื่อมต่อ Gmail ไม่สำเร็จ/);
      assert.deepEqual((await query("SELECT * FROM system_mail_settings")).rows[0],before);
    });
    await t.test("test delivery uses drafts without saving; failures are sanitized and attempts are durable",async()=>{
      const before=(await query("SELECT version FROM system_mail_settings")).rows[0].version;
      const body={...raw,version:2,password:"",testRecipient:"self@example.test"};
      const sent=await testSystemMail(owner,body,pool,env,factory);assert.match(sent.message,/ส่งอีเมลทดสอบ/);
      assert.equal(lastMail?.envelope.from,"sender@example.test");assert.deepEqual(lastMail?.envelope.to,["self@example.test"]);
      assert.ok(!lastMail?.text.includes("abcdefghijklmnop"));assert.ok(!lastMail?.text.includes("#token="));
      const failing:SmtpFactory=()=>({async sendMail(){throw Error("private-server-response");},close(){}});
      await assert.rejects(testSystemMail(owner,body,pool,env,failing),/ส่งอีเมลทดสอบไม่สำเร็จ/);
      await testSystemMail(owner,body,pool,env,factory);
      await assert.rejects(testSystemMail(owner,body,pool,env,factory),error=>(error as {status:number}).status===429);
      assert.equal((await query("SELECT version FROM system_mail_settings")).rows[0].version,before);
      const events=(await query("SELECT action,detail FROM system_mail_audit")).rows;
      assert.ok(events.some(row=>row.action==="test_failed"));assert.ok(!JSON.stringify(events).includes("abcdefghijklmnop"));assert.ok(!JSON.stringify(events).includes("private-server-response"));
    });
    await t.test("recovery messages use the database configuration immediately without tenant context",async()=>{
      Object.assign(process.env,env);
      await sendRecoveryMail({to:"recipient@example.test",url:env.NEXTAUTH_URL+"/reset-password#token="+"a".repeat(64),id:"b".repeat(64)},factory);
      assert.equal(lastMail?.from.name,"Updated name");assert.equal(lastMail?.from.address,"sender@example.test");
    });
  } finally {process.env=previous;globalDb.ckPool=oldPool;await memory.close();}
});
