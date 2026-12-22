import nextEnv from "@next/env";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, writeFile, readdir } from "node:fs/promises";
import Decimal from "decimal.js";
import { Pool } from "pg";
import { dbConfig } from "../lib/db-config";
import { verifyStagingDatabase } from "../lib/staging";
import { SANDBOX_BASE, sandboxConfig } from "../lib/flowaccount/config";
import { SandboxTransport } from "../lib/flowaccount/transport";
import { externalDocumentId, purchaseReadback } from "../lib/flowaccount/core";

register("./server-cli-loader.mjs", import.meta.url);
nextEnv.loadEnvConfig(process.cwd(), true);
if (!process.argv.includes("--approved-test-data")) throw Error("explicit_sandbox_test_approval_required");
Object.assign(process.env, { FLOW_MODE: "live", FLOW_ENVIRONMENT: "sandbox", FLOW_BASE_URL: SANDBOX_BASE, FLOW_API_APPROVED: "true", FLOW_SANDBOX_WRITE_APPROVED: "true", FLOW_PRODUCTION_SUBMISSION_ENABLED: "false" });
const previous = JSON.parse(await readFile(".local/sandbox-no-vat-uat-journal.json", "utf8"));
assert.equal(previous.environment, "sandbox");
assert.equal(previous.documentSerial, "RI2026100012");
assert.equal(previous.flowId, "156105");
const path = ".local/sandbox-status-uat-journal.json";
let journal: Record<string, any>;
try { journal = JSON.parse(await readFile(path, "utf8")); }
catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; journal = { environment: "sandbox", flowId: previous.flowId, documentSerial: previous.documentSerial, createdAt: new Date().toISOString() }; }
const persist = () => writeFile(path, JSON.stringify(journal, null, 2));
const pool = new Pool(dbConfig());
let serviceDb: { end(): Promise<void> } | undefined;
let stage = "preflight";
try {
  await verifyStagingDatabase(pool);
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); await c.query("SELECT pg_advisory_xact_lock(724001)");
    for (const name of (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort()) {
      if (!(await c.query("SELECT name FROM schema_migrations WHERE name=$1", [name])).rowCount) {
        await c.query(await readFile("migrations/" + name, "utf8"));
        await c.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
        console.log("Staging migration applied:", name);
      }
    }
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  const member = await pool.query("SELECT m.identity FROM memberships m JOIN password_accounts a ON a.identity=m.identity AND a.company_id=m.company_id WHERE m.company_id=$1 AND m.active AND m.role='admin' AND a.username='admin'", [process.env.APP_COMPANY_ID]);
  assert.equal(member.rowCount, 1);
  const actor = { id: member.rows[0].identity, company: process.env.APP_COMPANY_ID!, role: "admin" as const };
  const receipts = await import("../lib/receipts");
  serviceDb = (await import("../lib/db")).db();
  let draft = await receipts.read(actor, previous.draftId);
  assert.equal(draft.flow_id, previous.flowId); assert.equal(draft.flow_number, previous.documentSerial);
  assert.ok(draft.body.notes.startsWith("CK TEST NO VAT"));
  assert.equal(draft.totals.total, "10.49");
  const transport = new SandboxTransport({ ...sandboxConfig(), receiptReadOnly: true });
  const token = await transport.token();
  async function mutationOnce(name: string, method: string, suffix: string) {
    if (journal[name]?.state === "done") return;
    if (journal[name]) throw Error("ambiguous_test_mutation_inspect_before_retry");
    journal[name] = { state: "submitting" }; await persist();
    const response = await fetch(SANDBOX_BASE + "/purchases/" + previous.flowId + suffix, { method, redirect: "error", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(20000) });
    const raw = await response.json();
    journal[name] = { state: "unconfirmed", httpStatus: response.status, apiStatus: raw.status, code: raw.code }; await persist();
    assert.equal(response.ok, true); assert.equal(raw.status, true);
    journal[name].state = "done"; await persist();
  }
  async function refresh() {
    draft = await receipts.read(actor, previous.draftId);
    draft = await receipts.refreshFlowStatus(actor, draft.id, draft.version);
  }
  if (!journal.activeVerified) {
    const raw = purchaseReadback(await transport.get("/purchases/" + previous.flowId), previous.flowId);
    assert.equal(raw.data.externalDocumentId, externalDocumentId(draft.id));
    assert.equal(raw.data.documentSerial, previous.documentSerial);
    assert.ok(String(raw.data.remarks).startsWith("CK TEST NO VAT"));
    await refresh(); assert.equal(draft.flow_document_status, "active");
    const baseline = await receipts.dailyReport(actor, draft.body.date);
    journal.baselineTotal = baseline.total; journal.baselineSyncedTotal = baseline.syncedTotal;
    journal.activeVerified = true; await persist();
  }
  stage = "cancel";
  await mutationOnce("cancel", "POST", "/status/void");
  if (!journal.cancelVerified) {
    await refresh(); assert.equal(draft.flow_document_status, "cancelled");
    const report = await receipts.dailyReport(actor, draft.body.date);
    assert.equal(report.total, new Decimal(journal.baselineTotal).minus("10.49").toFixed(2));
    assert.equal(report.syncedTotal, new Decimal(journal.baselineSyncedTotal).minus("10.49").toFixed(2));
    journal.cancelVerified = true; await persist();
    console.log("Sandbox cancellation verified; report excludes 10.49 baht.");
  }
  stage = "restore";
  await mutationOnce("restore", "POST", "/status/awaiting");
  if (!journal.restoreVerified) {
    await refresh(); assert.equal(draft.flow_document_status, "active");
    assert.equal((await receipts.dailyReport(actor, draft.body.date)).total, journal.baselineTotal);
    journal.restoreVerified = true; await persist();
  }
  stage = "delete";
  await mutationOnce("delete", "DELETE", "");
  if (!journal.deleteVerified) {
    // Record the actual deleted-document API contract without logging document or credential data.
    const response = await fetch(SANDBOX_BASE + "/purchases/" + previous.flowId, { redirect: "error", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) });
    const raw = await response.json();
    journal.deletedReadResponse = { httpStatus: response.status, raw }; await persist();
    console.log(JSON.stringify({ deletedReadHttpStatus: response.status, apiStatus: raw.status, code: raw.code, dataKeys: raw.data && typeof raw.data === "object" ? Object.keys(raw.data) : [] }));
    await refresh(); assert.equal(draft.flow_document_status, "deleted");
    const report = await receipts.dailyReport(actor, draft.body.date);
    assert.equal(report.total, new Decimal(journal.baselineTotal).minus("10.49").toFixed(2));
    assert.equal(report.syncedTotal, new Decimal(journal.baselineSyncedTotal).minus("10.49").toFixed(2));
    assert.equal(report.receipts.find(r => r.id === draft.id)?.flow_document_status, "deleted");
    journal.deleteVerified = true; await persist();
  }
  const attempts = await pool.query("SELECT id FROM submission_attempts WHERE document_id=$1", [draft.id]);
  assert.equal(attempts.rowCount, 1);
  await assert.rejects(receipts.submit(actor, draft.id, draft.version, "sandbox"), (e: any) => e.status === 409);
  journal.result = { cancellation: true, restoration: true, deletion: true, excludedAmount: "10.49", duplicateBlocked: true, productionAccountingWrites: 0, verifiedAt: new Date().toISOString() };
  await persist(); console.log(JSON.stringify({ documentSerial: previous.documentSerial, ...journal.result }));
} catch (e) {
  console.error(JSON.stringify({ stage, error: e instanceof assert.AssertionError ? e.message : e instanceof Error && e.message.startsWith("ambiguous_") ? e.message : "details suppressed", journal: path }));
  process.exitCode = 1;
} finally { await pool.end(); await serviceDb?.end(); }
