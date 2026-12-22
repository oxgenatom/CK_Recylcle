import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("receipt settings and Flow company header stay isolated across active companies and environments", async () => {
  const memory = await PGlite.create();
  const previous = { ...process.env }, oldFetch = globalThis.fetch;
  const globalDb = globalThis as unknown as { ckPool?: Pool }, oldPool = globalDb.ckPool;
  const query = async (sql: string, values: unknown[] = []) => { const r = await memory.query<Record<string, any>>(sql, values); return { ...r, rowCount: r.rows.length || r.affectedRows }; };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  globalDb.ckPool = pool;
  Object.assign(process.env, { CK_MULTI_TENANT_ENABLED: "true", FLOW_MODE: "mock", FLOW_ENVIRONMENT: "production", FLOW_PRODUCTION_READ_APPROVED: "true", APP_COMPANY_ID: "legacy", CK_INTEGRATION_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  const { TenantService } = await import("../lib/tenancy");
  const { saveCompanyFlow } = await import("../lib/company-flow");
  const { getReceiptPrintSettings, saveReceiptPrintSettings } = await import("../lib/receipt-print-storage");
  const { fetchCompanyHeader } = await import("../lib/flowaccount/client");
  try {
    for (const name of (await readdir("migrations")).filter(n => n.endsWith(".sql")).sort()) await memory.exec(await readFile("migrations/" + name, "utf8"));
    const tenants = new TenantService(pool);
    const first = await tenants.signup({ username: "receipt-company-a", password: "Synthetic-Receipt-Password-2026!", displayName: "Owner A", tenantName: "Tenant A", companyName: "Company A" }, "receipt-a");
    const second = await tenants.signup({ username: "receipt-company-b", password: "Synthetic-Receipt-Password-2026!", displayName: "Owner B", tenantName: "Tenant B", companyName: "Company B" }, "receipt-b");
    const identity = async (name: string) => String((await query("SELECT identity FROM password_accounts WHERE username=$1", [name])).rows[0].identity);
    const a = { id: await identity("receipt-company-a"), company: first.companyId, role: "admin" as const };
    const b = { id: await identity("receipt-company-b"), company: second.companyId, role: "admin" as const };
    const initial = await getReceiptPrintSettings(a);
    assert.equal(initial.settings.companyName, "Company A");
    await saveReceiptPrintSettings(a, { ...initial.settings, headerText: "Header A", referencePrefix: "ME", dateFormat: "thai-long" }, 0);
    assert.equal((await getReceiptPrintSettings(a)).settings.dateFormat, "thai-long");
    assert.equal((await getReceiptPrintSettings(b)).settings.dateFormat, "iso");
    assert.equal((await getReceiptPrintSettings(a)).settings.referencePrefix, "ME");
    assert.equal((await getReceiptPrintSettings(b)).settings.referencePrefix, "CK");
    assert.equal((await getReceiptPrintSettings(a)).settings.headerText, "Header A");
    assert.equal((await getReceiptPrintSettings(b)).settings.headerText, "");
    assert.equal((await getReceiptPrintSettings(b)).settings.companyName, "Company B");
    await assert.rejects(saveReceiptPrintSettings({ ...a, company: b.company }, initial.settings, 0), /ถูกยกเลิก/);
    for (const [actor, client] of [[a, "client-a"], [b, "client-b"]] as const)
      await saveCompanyFlow(actor.id, { companyId: actor.company, environment: "production", clientId: client, clientSecret: "fixture-secret", allowSubmission: false }, pool);
    process.env.FLOW_MODE = "live";
    let fail = false;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/token")) {
        const client = new URLSearchParams(String(init?.body)).get("client_id");
        assert.ok(client === "client-a" || client === "client-b");
        return Response.json({ access_token: client, token_type: "Bearer", expires_in: 3600 });
      }
      assert.equal(url, "https://openapi.flowaccount.com/v1/company/info");
      if (fail) return new Response("private failure details", { status: 500 });
      const client = (init?.headers as Record<string, string>).Authorization;
      return Response.json({ status: true, data: { companyId: client === "Bearer client-a" ? 101 : 102, compnayName: client === "Bearer client-a" ? "Flow Company A" : "Flow Company B" } });
    };
    const headerA = await fetchCompanyHeader(a.company), headerB = await fetchCompanyHeader(b.company);
    assert.equal(headerA.companyName, "Flow Company A"); assert.equal(headerB.companyName, "Flow Company B");
    assert.equal(headerA.source, "flowaccount");
    fail = true;
    await assert.rejects(fetchCompanyHeader(a.company), /ดึงข้อมูลบริษัทจาก FlowAccount ไม่สำเร็จ/);
    assert.equal((await getReceiptPrintSettings(a)).version, 0, "mock and production settings are separate");
    assert.equal((await getReceiptPrintSettings(a)).settings.dateFormat, "iso");
    await saveReceiptPrintSettings(a, { ...initial.settings, headerText: "Production A", referencePrefix: "PROD" }, 0);
    await query("UPDATE companies SET flow_environment='sandbox' WHERE id=$1", [a.company]);
    assert.equal((await getReceiptPrintSettings(a)).version, 0);
    assert.equal((await getReceiptPrintSettings(a)).settings.referencePrefix, "CK");
    await query("UPDATE companies SET flow_environment='production' WHERE id=$1", [a.company]);
    assert.equal((await getReceiptPrintSettings(a)).settings.headerText, "Production A");
    assert.equal((await getReceiptPrintSettings(a)).settings.referencePrefix, "PROD");
    await query("UPDATE tenant_memberships SET status='suspended' WHERE identity=$1", [a.id]);
    await assert.rejects(saveReceiptPrintSettings(a, initial.settings, 1), /ถูกยกเลิก/);
  } finally {
    globalThis.fetch = oldFetch; globalDb.ckPool = oldPool;
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous); await memory.close();
  }
});
