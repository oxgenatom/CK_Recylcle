import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
register("../scripts/server-cli-loader.mjs", import.meta.url);
const { PasswordRecoveryService, recoveryMessage } = await import("../lib/password-recovery");
const { recoveryMailConfig, gmailTransportOptions, sendRecoveryMail } = await import("../lib/password-reset-mail");
const { recoveryJson, recoveryIp } = await import("../lib/password-recovery-http");
const { TenantService } = await import("../lib/tenancy");
const { verifyPassword } = await import("../lib/passwords");

test("password recovery: real migrations, mail, atomic consumption, revocation and tenant isolation", async t => {
  const memory = await PGlite.create();
  const previous = { ...process.env }, originalFetch = globalThis.fetch;
  const query = async (sql: string, values: unknown[] = []) => {
    const result = await memory.query<Record<string, any>>(sql, values);
    return { ...result, rowCount: result.rows.length || result.affectedRows };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  const globalDb = globalThis as unknown as { ckPool?: Pool }, oldPool = globalDb.ckPool;
  globalDb.ckPool = pool;
  Object.assign(process.env, {
    CK_MULTI_TENANT_ENABLED: "true", DATABASE_URL: "postgres://postgres@127.0.0.1/recovery-test",
    NEXTAUTH_URL: "https://ck.example.test", NEXTAUTH_SECRET: randomBytes(32).toString("hex"),
    CK_RECOVERY_GMAIL_USER: "sender@example.test", CK_RECOVERY_GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop",
  });
  delete process.env.VERCEL; delete process.env.VERCEL_ENV;
  const mails: { to: string; url: string; id: string }[] = [];
  const service = new PasswordRecoveryService(pool, async mail => { mails.push(mail); });
  const config = recoveryMailConfig();
  const token = (mail = mails.at(-1)!) => new URLSearchParams(new URL(mail.url).hash.slice(1)).get("token")!;
  let ip = 0;
  const request = (identifier: string) => service.request({ identifier }, "fixture-ip-" + ++ip, config);
  const reset = (value: string, password = "New-Synthetic-Password-2026!") => service.reset({ token: value, password }, "fixture-reset-" + ++ip, config.secret);
  try {
    for (const name of (await readdir("migrations")).filter(n => n.endsWith(".sql")).sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    const tenants = new TenantService(pool);
    const first = await tenants.signup({ username: "recover-owner-one", password: "Original-Synthetic-Password!", displayName: "One", tenantName: "One", companyName: "One", email: "one@example.test" }, "signup-one");
    const second = await tenants.signup({ username: "recover-owner-two", password: "Original-Synthetic-Password!", displayName: "Two", tenantName: "Two", companyName: "Two", email: "two@example.test" }, "signup-two");
    await tenants.signup({ username: "no-recovery-email", password: "Original-Synthetic-Password!", displayName: "No email", tenantName: "No email", companyName: "No email" }, "signup-none");
    const identity = (await query("SELECT identity FROM password_accounts WHERE username='recover-owner-one'")).rows[0].identity;
    const identity2 = (await query("SELECT identity FROM password_accounts WHERE username='recover-owner-two'")).rows[0].identity;
    await t.test("requests work without a selected company; only hashes are stored; links use canonical origin and fragments", async () => {
      await request(" RECOVER-OWNER-ONE ");
      assert.equal(mails.length, 1); assert.equal(mails[0].to, "one@example.test");
      assert.equal(new URL(mails[0].url).origin, config.origin);
      assert.equal(new URL(mails[0].url).search, "");
      const row = (await query("SELECT * FROM password_reset_tokens")).rows[0];
      assert.notEqual(row.token_hash, token()); assert.match(row.token_hash, /^[a-f0-9]{64}$/);
      assert.equal(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime(), 30 * 60 * 1000);
      assert.equal((await query("SELECT session_version FROM password_accounts WHERE identity=$1", [identity])).rows[0].session_version, 1);
    });
    await t.test("unknown users, users without email, disabled profiles and suspended tenants produce no mail", async () => {
      const before = mails.length;
      assert.equal(await request("absent-user"), undefined);
      assert.equal(await request("no-recovery-email"), undefined);
      await query("UPDATE profiles SET status='disabled' WHERE identity=$1", [identity2]);
      await request("two@example.test");
      await query("UPDATE profiles SET status='active' WHERE identity=$1", [identity2]);
      await query("UPDATE tenants SET status='suspended' WHERE id=$1", [second.tenantId]);
      await request("recover-owner-two");
      await query("UPDATE tenants SET status='active' WHERE id=$1", [second.tenantId]);
      assert.equal(mails.length, before);
      assert.ok(recoveryMessage.includes("หากข้อมูลตรง"));
    });
    await t.test("email lookup is case-insensitive and a new request preserves earlier links", async () => {
      await request("ONE@EXAMPLE.TEST");
      assert.equal(mails.length, 2);
      assert.equal((await query("SELECT count(*) FROM password_reset_tokens WHERE used_at IS NULL")).rows[0].count, 2);
    });
    await t.test("wrong tokens, short/multibyte-long passwords and unchanged passwords are rejected", async () => {
      await assert.rejects(reset("f".repeat(64)), /ลิงก์/);
      await assert.rejects(reset(token(), "short"), /12/);
      await assert.rejects(reset(token(), "ก".repeat(100)), /256/);
      await assert.rejects(reset(token(), "Original-Synthetic-Password!"), /ต่างจาก/);
    });
    await t.test("successful reset changes only the global identity, revokes every old session/link and clears login throttling", async () => {
      const secondBefore = (await query("SELECT password_hash,session_version FROM password_accounts WHERE identity=$1", [identity2])).rows[0];
      await query("INSERT INTO login_limits(username,attempts) VALUES('recover-owner-one',6)");
      await reset(token(mails[0]));
      const account = (await query("SELECT * FROM password_accounts WHERE identity=$1", [identity])).rows[0];
      assert.equal(await verifyPassword("New-Synthetic-Password-2026!", account.password_hash), true);
      assert.equal(await verifyPassword("Original-Synthetic-Password!", account.password_hash), false);
      assert.equal(account.session_version, 2); assert.equal(account.must_change, false);
      assert.equal((await query("SELECT count(*) FROM login_limits WHERE username='recover-owner-one'")).rows[0].count, 0);
      assert.equal((await query("SELECT count(*) FROM password_reset_tokens WHERE used_at IS NULL")).rows[0].count, 0);
      assert.deepEqual((await query("SELECT password_hash,session_version FROM password_accounts WHERE identity=$1", [identity2])).rows[0], secondBefore);
      await assert.rejects(reset(token(mails[0])), /ลิงก์/);
      await assert.rejects(reset(token(mails[1])), /ลิงก์/);
    });
    await t.test("expired tokens are rejected", async () => {
      await request("two@example.test"); const expired = token();
      await query("UPDATE password_reset_tokens SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE identity=$1", [identity2]);
      await assert.rejects(reset(expired), /ลิงก์/);
    });
    await t.test("password changes after issuance invalidate the token via session version", async () => {
      await request("recover-owner-two"); const stale = token();
      await query("UPDATE password_accounts SET session_version=session_version+1 WHERE identity=$1", [identity2]);
      await assert.rejects(reset(stale), /ลิงก์/);
    });
    await t.test("changed recovery address and newly disabled membership prevent consumption", async () => {
      await query("DELETE FROM password_reset_limits");
      await request("two@example.test"); const changed = token();
      await query("UPDATE profiles SET email='changed@example.test' WHERE identity=$1", [identity2]);
      await assert.rejects(reset(changed), /ลิงก์/);
      await request("changed@example.test"); const suspended = token();
      await query("UPDATE tenant_memberships SET status='suspended' WHERE identity=$1", [identity2]);
      await assert.rejects(reset(suspended), /ลิงก์/);
      await query("UPDATE tenant_memberships SET status='active' WHERE identity=$1", [identity2]);
    });
    await t.test("rate limits persist outside failed transactions, hide account throttling and bound IP attempts", async () => {
      await query("DELETE FROM password_reset_limits");
      const before = mails.length;
      for (let i = 0; i < 4; i++) await request("recover-owner-one");
      assert.equal(mails.length - before, 3);
      for (let i = 0; i < 10; i++) await service.request({ identifier: "absent-" + i }, "same-ip", config);
      await assert.rejects(service.request({ identifier: "absent-last" }, "same-ip", config), error => (error as { status: number }).status === 429);
      for (let i = 0; i < 20; i++) await assert.rejects(service.reset({ token: "f".repeat(64), password: "Test-New-Password!" }, "reset-same-ip", config.secret), /ลิงก์/);
      await assert.rejects(service.reset({}, "reset-same-ip", config.secret), error => (error as { status: number }).status === 429);
      assert.ok((await query("SELECT key FROM password_reset_limits")).rows.every(row => /^[a-f0-9]{64}$/.test(row.key)));
      await query("UPDATE password_reset_limits SET window_start=now()-interval '16 minutes'");
      await service.request({ identifier: "absent-last" }, "same-ip", config);
    });
    await t.test("email settings require current password; duplicates are private; forced-change users are denied", async () => {
      await assert.rejects(service.setEmail(identity, { email: "new@example.test", currentPassword: "wrong" }, config.secret), /รหัสผ่าน/);
      await assert.rejects(service.setEmail(identity, { email: "changed@example.test", currentPassword: "New-Synthetic-Password-2026!" }, config.secret), /ไม่สามารถใช้อีเมล/);
      assert.equal((await query("SELECT email FROM profiles WHERE identity=$1", [identity])).rows[0].email, "one@example.test");
      await query("UPDATE password_accounts SET must_change=true WHERE identity=$1", [identity]);
      await assert.rejects(service.setEmail(identity, { email: "new@example.test", currentPassword: "New-Synthetic-Password-2026!" }, config.secret), /ครั้งแรก/);
      await query("UPDATE password_accounts SET must_change=false WHERE identity=$1", [identity]);
      await service.setEmail(identity, { email: " NEW@EXAMPLE.TEST ", currentPassword: "New-Synthetic-Password-2026!" }, config.secret);
      assert.equal((await query("SELECT email FROM profiles WHERE identity=$1", [identity])).rows[0].email, "new@example.test");
      assert.equal((await query("SELECT session_version FROM password_accounts WHERE identity=$1", [identity])).rows[0].session_version, 3);
      assert.equal((await query("SELECT count(*) FROM password_reset_tokens WHERE identity=$1 AND used_at IS NULL", [identity])).rows[0].count, 0);
    });
    await t.test("single-company mode restricts requests and consumption to the configured company", async () => {
      await query("DELETE FROM password_reset_limits");
      process.env.CK_MULTI_TENANT_ENABLED = "false"; process.env.APP_COMPANY_ID = first.companyId;
      const before = mails.length;
      await request("changed@example.test"); assert.equal(mails.length, before);
      await request("new@example.test"); assert.equal(mails.length, before + 1);
      process.env.APP_COMPANY_ID = second.companyId;
      await assert.rejects(reset(token()), /ลิงก์/);
      process.env.CK_MULTI_TENANT_ENABLED = "true";
    });
    await t.test("Gmail SMTP uses verified TLS, a structured envelope, App Password, deadline and explicit connection cleanup", async () => {
      let closed = false, sent: Record<string, any> | undefined;
      await sendRecoveryMail(mails[0], options => {
        assert.equal(options.host, "smtp.gmail.com"); assert.equal(options.port, 465); assert.equal(options.secure, true);
        assert.equal(options.tls.rejectUnauthorized, true); assert.equal(options.tls.minVersion, "TLSv1.2");
        assert.equal(options.auth.user, "sender@example.test"); assert.equal(options.auth.pass, "abcdefghijklmnop");
        assert.equal(options.disableUrlAccess, true); assert.equal(options.disableFileAccess, true);
        return { async sendMail(message) { sent = message; return { accepted: ["one@example.test"], rejected: [] }; }, close() { closed = true; } };
      });
      assert.equal(closed, true); assert.deepEqual(sent?.to, [{ address: "one@example.test" }]);
      assert.deepEqual(sent?.envelope, { from: "sender@example.test", to: ["one@example.test"] });
      assert.match(sent?.text, /30/); assert.ok(sent?.signal instanceof AbortSignal);
      assert.equal(sent?.messageId, "<ck-password-reset-" + mails[0].id + "@example.test>");
      closed = false;
      await assert.rejects(sendRecoveryMail(mails[0], () => ({ async sendMail() { throw new Error("private-SMTP-response"); }, close() { closed = true; } })), /^Error: password_recovery_delivery_failed$/);
      assert.equal(closed, true);
      await assert.rejects(sendRecoveryMail(mails[0], () => ({ async sendMail() { return { accepted: [], rejected: ["one@example.test"] }; }, close() {} })), /delivery_failed/);
      assert.equal(gmailTransportOptions().socketTimeout, 8000);
    });
    await t.test("mail failures return the same outcome and leave ambiguous deliveries usable", async () => {
      await query("DELETE FROM password_reset_limits");
      const originalError = console.error, logged: unknown[][] = [];
      console.error = (...args) => { logged.push(args); };
      try {
        const failing = new PasswordRecoveryService(pool, async () => { throw new Error("private-token-and-provider-error"); });
        assert.equal(await failing.request({ identifier: "new@example.test" }, "delivery-failure-ip", config), undefined);
        assert.deepEqual(logged, [["password_recovery_delivery_failed"]]);
      } finally { console.error = originalError; }
    });
    await t.test("configuration fails closed; body size, Origin and IP headers are enforced", async () => {
      process.env.NEXTAUTH_URL = "http://attacker.example";
      assert.throws(recoveryMailConfig, /not_configured/);
      process.env.NEXTAUTH_URL = config.origin;
      delete process.env.CK_RECOVERY_GMAIL_APP_PASSWORD;
      assert.throws(recoveryMailConfig, /not_configured/);
      process.env.CK_RECOVERY_GMAIL_APP_PASSWORD = "too-short";
      assert.throws(recoveryMailConfig, /not_configured/);
      process.env.CK_RECOVERY_GMAIL_APP_PASSWORD = "abcdefghijklmnop";
      await assert.rejects(recoveryJson(new Request(config.origin, { method: "POST", headers: { Origin: "https://attacker.example", "Content-Type": "application/json" }, body: "{}" })), /Origin/);
      await assert.rejects(recoveryJson(new Request(config.origin, { method: "POST", headers: { Origin: config.origin, "Content-Type": "application/json" }, body: "x".repeat(4097) })), /ใหญ่/);
      assert.deepEqual(await recoveryJson(new Request(config.origin, { method: "POST", headers: { Origin: config.origin, "Content-Type": "application/json" }, body: "{}" })), {});
      const spoofed = new Request(config.origin, { headers: { "x-forwarded-for": "attacker", "x-real-ip": "attacker" } });
      assert.equal(recoveryIp(spoofed), "local");
      process.env.VERCEL = "1";
      assert.equal(recoveryIp(spoofed), "unknown");
      assert.equal(recoveryIp(new Request(config.origin, { headers: { "x-vercel-forwarded-for": "trusted, ignored" } })), "trusted");
    });
  } finally {
    globalThis.fetch = originalFetch; globalDb.ckPool = oldPool;
    process.env = previous;
    await memory.close();
  }
});
