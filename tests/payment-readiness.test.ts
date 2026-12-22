import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { paymentIssues } from "../lib/payment-readiness";
register("../scripts/server-cli-loader.mjs", import.meta.url);

const bank = { name: "ธนาคารทดสอบ", accountName: "ผู้รับทดสอบ", accountNumber: "0012345678", branch: "" };

test("payment readiness names each missing field, rejects bad account and zero total, and accepts leading zeroes", () => {
  assert.deepEqual(paymentIssues(undefined).map(i => i.field), ["accountName", "name", "accountNumber"]);
  assert.deepEqual(paymentIssues({ ...bank, accountName: "   " }).map(i => i.message), ["ยังไม่ได้กรอกชื่อบัญชีผู้รับ"]);
  for (const accountNumber of ["12345", "123456789012345678901", "012-345-6789", "abcdef"])
    assert.match(paymentIssues({ ...bank, accountNumber })[0].message, /6–20/);
  assert.deepEqual(paymentIssues(bank, "251.50"), []);
  assert.deepEqual(paymentIssues({ ...bank, accountNumber: " 0012345678 " }), []);
  assert.deepEqual(paymentIssues(bank, "0.00").map(i => i.field), ["amount"]);
});

test("incomplete drafts can be saved but cannot be reviewed, queued or sent; corrected bank is preserved and can be queued", async () => {
  const memory = await PGlite.create();
  const oldEnv = { ...process.env };
  for (const file of (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort())
    await memory.exec(await readFile("migrations/" + file, "utf8"));
  await memory.exec("INSERT INTO companies VALUES('readiness-test','Test'); INSERT INTO profiles(identity) VALUES('admin'); INSERT INTO memberships(identity,company_id,role) VALUES('admin','readiness-test','admin')");
  const socket = new PGLiteSocketServer({ db: memory, host: "127.0.0.1", port: 54335, maxConnections: 1 });
  await socket.start();
  Object.assign(process.env, { DATABASE_URL: "postgres://postgres@127.0.0.1:54335/postgres", DATABASE_CA_BASE64: "", DATABASE_TLS_SERVERNAME: "", DB_POOL_MAX: "1", FLOW_MODE: "mock", FLOW_ENVIRONMENT: "sandbox" });
  const { db } = await import("../lib/db");
  const receipts = await import("../lib/receipts");
  const { reviewAction } = await import("../lib/reviews");
  const { enqueueSubmission } = await import("../lib/submission-queue");
  const actor = { id: "admin", company: "readiness-test", role: "admin" as const };
  const raw = { supplierId: "101", buyer: "Example", date: "2026-12-12", reference: "", notes: "", warehouse: "", po: "", vatMode: "none", discount: "0", items: [{ productId: "201", quantity: "1", price: "251.50" }] };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error("unexpected_upstream_call"); };
  try {
    let d = await receipts.save(actor, raw);
    assert.equal(d.status, "draft");
    await assert.rejects(receipts.submit(actor, d.id, d.version), /ชื่อบัญชีผู้รับ.*ธนาคาร.*เลขบัญชี/);
    await assert.rejects(reviewAction(actor, d.id, d.version, "request-review", ""), /ชื่อบัญชีผู้รับ/);
    assert.equal((await db().query("SELECT count(*)::int n FROM submission_attempts")).rows[0].n, 0);
    await db().query("UPDATE receiving_documents SET mode='live',body=jsonb_set(body,'{catalogEnvironment}','\"production\"') WHERE id=$1", [d.id]);
    Object.assign(process.env, { FLOW_MODE: "live", FLOW_ENVIRONMENT: "production", FLOW_BASE_URL: "https://openapi.flowaccount.com/v1", FLOW_PRODUCTION_READ_APPROVED: "true", FLOW_PRODUCTION_SUBMISSION_ENABLED: "true", FLOW_PRODUCTION_CLIENT_ID: "fixture-only", FLOW_PRODUCTION_CLIENT_SECRET: "fixture-only" });
    await assert.rejects(receipts.submit(actor, d.id, d.version, "production"), /เลขบัญชี/);
    await assert.rejects(enqueueSubmission(actor, d.id, d.version, "production"), /เลขบัญชี/);
    assert.equal((await db().query("SELECT count(*)::int n FROM draft_reviews")).rows[0].n, 0);
    assert.equal((await db().query("SELECT count(*)::int n FROM submission_jobs")).rows[0].n, 0);
    // Return the isolated fixture to mock for editing, with no upstream catalog calls.
    Object.assign(process.env, { FLOW_MODE: "mock", FLOW_ENVIRONMENT: "sandbox" });
    await db().query("UPDATE receiving_documents SET mode='mock',body=jsonb_set(body,'{catalogEnvironment}','\"mock\"') WHERE id=$1", [d.id]);
    d = await receipts.save(actor, { ...raw, bank }, d.id, d.version);
    assert.deepEqual(d.body.bank, bank);
    assert.equal(d.body.supplier.bank, undefined);
    await db().query("UPDATE receiving_documents SET mode='live',body=jsonb_set(body,'{catalogEnvironment}','\"production\"') WHERE id=$1", [d.id]);
    Object.assign(process.env, { FLOW_MODE: "live", FLOW_ENVIRONMENT: "production" });
    const queued = await enqueueSubmission(actor, d.id, d.version, "production");
    assert.equal(queued.submission_job?.status, "queued");
    assert.equal((await db().query("SELECT count(*)::int n FROM submission_attempts")).rows[0].n, 0);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await db().end(); await socket.stop(); await memory.close();
    for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
    Object.assign(process.env, oldEnv);
  }
});
