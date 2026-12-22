import nextEnv from "@next/env";
import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { dbConfig } from "../lib/db-config";
import { verifyStagingDatabase } from "../lib/staging";
import { SANDBOX_BASE, sandboxConfig } from "../lib/flowaccount/config";
import { payload, purchaseReadback, verifyPurchaseReadback } from "../lib/flowaccount/core";
import { SandboxTransport } from "../lib/flowaccount/transport";
import type { Product, Supplier } from "../lib/model";

register("./server-cli-loader.mjs", import.meta.url);
nextEnv.loadEnvConfig(process.cwd(), true);
if (!process.argv.includes("--approved-test-data")) throw Error("explicit_sandbox_test_approval_required");
Object.assign(process.env, {
  FLOW_MODE: "live", FLOW_ENVIRONMENT: "sandbox", FLOW_BASE_URL: SANDBOX_BASE,
  FLOW_API_APPROVED: "true", FLOW_SANDBOX_WRITE_APPROVED: "true",
  FLOW_PRODUCTION_SUBMISSION_ENABLED: "false",
});
sandboxConfig();
const journalPath = ".local/sandbox-no-vat-uat-journal.json";
await mkdir(".local", { recursive: true });
let journal: Record<string, any>;
try { journal = JSON.parse(await readFile(journalPath, "utf8")); }
catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  journal = { environment: "sandbox", approvedTest: "one no-VAT receipt", createdAt: new Date().toISOString() };
}
assert.equal(journal.environment, "sandbox");
const persist = () => writeFile(journalPath, JSON.stringify(journal, null, 2));
const pool = new Pool(dbConfig());
let serviceDb: { end(): Promise<void> } | undefined;
let stage = "database-preflight";
try {
  await verifyStagingDatabase(pool);
  // Additive schema upgrades only, on the explicitly verified staging target.
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(724001)");
    for (const name of (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort()) {
      if (!(await c.query("SELECT name FROM schema_migrations WHERE name=$1", [name])).rowCount) {
        await c.query(await readFile("migrations/" + name, "utf8"));
        await c.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
        console.log("Staging migration applied:", name);
      }
    }
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK"); throw e; }
  finally { c.release(); }
  const member = await pool.query("SELECT m.identity FROM memberships m JOIN password_accounts a ON a.identity=m.identity AND a.company_id=m.company_id WHERE m.company_id=$1 AND m.active AND m.role='admin' AND a.username='admin'", [process.env.APP_COMPANY_ID]);
  assert.equal(member.rowCount, 1);
  const actor = { id: member.rows[0].identity, role: "admin" as const, company: process.env.APP_COMPANY_ID! };
  const receipts = await import("../lib/receipts");
  serviceDb = (await import("../lib/db")).db();
  if (!journal.draftId) {
    stage = "catalog-refresh";
    console.log("Refreshing complete Sandbox catalog; no masters will be created.");
    let masters = await receipts.masters(actor, true);
    while ("loading" in masters && masters.loading) {
      await new Promise(r => setTimeout(r, 3500));
      masters = await receipts.masters(actor);
    }
    const supplier = (masters.suppliers as Supplier[]).find(s => /CK TEST/i.test(s.name)) || masters.suppliers[0];
    const eligible = (masters.products as Product[]).filter(p => p.vatType === 3 && Number.isSafeInteger(Number(p.id)) && p.unit.length <= 10);
    const product = eligible.find(p => /CK TEST/i.test(p.name)) || eligible[0];
    assert.ok(supplier && product, "Sandbox supplier and eligible product required");
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const draft = await receipts.save(actor, {
      supplierId: supplier.id, buyer: "ทิพสุคนธ์ สิงคะกุล", date, reference: "",
      notes: "CK TEST NO VAT — ทดสอบ Sandbox เท่านั้น ตามคำขอวันที่ 21/10/2026",
      warehouse: "", po: "", vatMode: "none", discount: "0",
      items: [{ productId: product.id, quantity: "1.2345", price: "8.50" }],
    });
    journal.draftId = draft.id;
    await persist();
  }
  let draft = await receipts.read(actor, journal.draftId);
  assert.equal(draft.body.vatMode, "none");
  assert.equal(draft.totals.total, "10.49");
  assert.equal(draft.totals.vat, "0.00");
  assert.equal(draft.body.buyer, "ทิพสุคนธ์ สิงคะกุล");
  if (draft.status === "draft" && !journal.postAttempted) {
    stage = "single-submission";
    console.log("Submitting one no-VAT receipt to Sandbox through the app service.");
    journal.postAttempted = true; await persist();
    // A stopped/ambiguous attempt is never automatically repeated.
    draft = await receipts.submit(actor, draft.id, draft.version, "sandbox");
  }
  journal.localStatus = draft.status; journal.flowId = draft.flow_id; journal.documentSerial = draft.flow_number;
  await persist();
  assert.equal(draft.status, "synced", "Inspect saved draft and journal before any retry");
  assert.ok(draft.flow_id && draft.flow_number);
  stage = "readback";
  const transport = new SandboxTransport({ ...sandboxConfig(), receiptReadOnly: true });
  const raw = purchaseReadback(await transport.get("/purchases/" + draft.flow_id), draft.flow_id);
  const expected = payload(draft.body, draft.id);
  verifyPurchaseReadback(raw.data, expected, draft.flow_id, draft.flow_number!);
  if (raw.data.isVat !== undefined) assert.equal(String(raw.data.isVat), "false");
  assert.equal(Number(raw.data.vatAmount), 0);
  assert.equal(Number(raw.data.totalWithoutVat), 10.49);
  const attemptsBefore = await pool.query("SELECT id FROM submission_attempts WHERE document_id=$1", [draft.id]);
  assert.equal(attemptsBefore.rowCount, 1);
  stage = "duplicate-guard";
  await assert.rejects(receipts.submit(actor, draft.id, draft.version, "sandbox"), (e: any) => e.status === 409);
  const attemptsAfter = await pool.query("SELECT id FROM submission_attempts WHERE document_id=$1", [draft.id]);
  assert.deepEqual(attemptsAfter.rows, attemptsBefore.rows);
  journal.readback = {
    verified: true, verifiedAt: new Date().toISOString(), isVatInclusive: raw.data.isVatInclusive,
    vat: raw.data.vatAmount, net: raw.data.totalWithoutVat, total: raw.data.grandTotal,
    status: raw.data.statusString, buyerVerified: true, itemsVerified: true, duplicateBlocked: true,
  };
  if (!journal.readbackAudited) {
    await pool.query("INSERT INTO audit_events(document_id,actor,action,detail) VALUES($1,$2,'readback_verified',$3)", [draft.id, actor.id, JSON.stringify(journal.readback)]);
    journal.readbackAudited = true;
  }
  await persist();
  console.log(JSON.stringify({ environment: "sandbox", documentSerial: draft.flow_number, flowId: draft.flow_id, readback: journal.readback }));
} catch (e) {
  console.error(JSON.stringify({ stage, error: e instanceof assert.AssertionError ? e.message : (e as { code?: string }).code || "details suppressed", journal: journalPath, instruction: "Inspect known draft/Flow ID before retry; never repeat an ambiguous POST." }));
  process.exitCode = 1;
} finally { await pool.end(); await serviceDb?.end(); }
