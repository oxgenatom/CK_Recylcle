import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { purchaseStatusObservation, purchaseConnectionKey } from "../lib/flowaccount/document-status";
import { externalDocumentId } from "../lib/flowaccount/core";
import { SandboxTransport } from "../lib/flowaccount/transport";
import type { Receipt } from "../lib/model";

register("../scripts/server-cli-loader.mjs", import.meta.url);
const sample = { id: "11111111-1111-4111-8111-111111111111", flow_id: "123", flow_number: "RI123", flow_connection_key: "connection" } as Receipt;
const data = { documentId: 123, documentSerial: "RI123", externalDocumentId: externalDocumentId(sample.id), status: 1, statusString: "awaiting" };
test("status normalization requires exact receipt identity and explicit status", () => {
  assert.equal(purchaseStatusObservation({ status: true, data }, sample, "connection").state, "active");
  assert.equal(purchaseStatusObservation({ status: true, data: { ...data, statusString: "void" } }, sample, "connection").state, "cancelled");
  assert.equal(purchaseStatusObservation({ status: true, data: { ...data, isDelete: true } }, { ...sample, flow_connection_key: null }, "connection").state, "deleted");
  assert.equal(purchaseStatusObservation({ status: true, data: { ...data, isDelete: "true", statusString: "void" } }, sample, "connection").state, "deleted");
  assert.equal(purchaseStatusObservation({ status: false, code: 190000 }, sample, "connection").state, "deleted");
  for (const raw of [{ status: false }, { status: true, data: { list: [] } }, { status: true, data: { ...data, externalDocumentId: "other" } }, { status: true, data: { ...data, documentSerial: "other" } }, { status: true, data: { ...data, statusString: "new-unknown-status" } }])
    assert.throws(() => purchaseStatusObservation(raw, sample, "connection"));
  assert.throws(() => purchaseStatusObservation({ status: false, code: 190000 }, sample, "other-company"), /connection_unverified/);
  assert.throws(() => purchaseStatusObservation({ status: false, code: 190000 }, { ...sample, flow_connection_key: null }, "connection"), /connection_unverified/);
});

test("status transport accepts only explicit not-found and never writes documents", async () => {
  for (const httpStatus of [200, 400, 404]) {
    const transport = new SandboxTransport({ baseUrl: "https://openapi.flowaccount.com/test", clientId: "fixture", clientSecret: "fixture", receiptReadOnly: true,
      fetcher: async (url, options) => {
        if (String(url).endsWith("/token")) return Response.json({ access_token: "fixture", token_type: "bearer", expires_in: 3600 });
        assert.equal(options?.method, undefined);
        assert.equal(String(url), "https://openapi.flowaccount.com/test/purchases/123");
        return Response.json({ status: false, code: 190000 }, { status: httpStatus });
      } });
    assert.deepEqual(await transport.purchaseStatus("123"), { status: false, code: 190000 });
    await assert.rejects(transport.purchaseStatus("../123"));
    await assert.rejects(transport.purchase({}, "fixture"), /read_only/);
  }
});

test("refresh persists terminal status, excludes report quantities, restores active, and fails closed", async () => {
  const memory = await PGlite.create();
  for (const file of (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort()) await memory.exec(await readFile("migrations/" + file, "utf8"));
  await memory.exec("INSERT INTO companies VALUES('status-test','CK Recycle'),('other','Other'); INSERT INTO profiles(identity) VALUES('admin'),('editor'); INSERT INTO memberships(identity,company_id,role) VALUES('admin','status-test','admin'),('editor','status-test','editor');");
  const socket = new PGLiteSocketServer({ db: memory, host: "127.0.0.1", port: 54332, maxConnections: 1 });
  await socket.start();
  Object.assign(process.env, { DATABASE_URL: "postgres://postgres@127.0.0.1:54332/postgres", DATABASE_CA_BASE64: "", DATABASE_TLS_SERVERNAME: "", DB_POOL_MAX: "1", FLOW_MODE: "mock", FLOW_ENVIRONMENT: "sandbox", CK_DB_ENVIRONMENT: "staging", APP_COMPANY_ID: "status-test" });
  const { db } = await import("../lib/db");
  const r = await import("../lib/receipts");
  const actor = { id: "admin", company: "status-test", role: "admin" as const };
  const raw = { supplierId: "101", buyer: "test", date: "2026-10-21", reference: "", notes: "", warehouse: "", po: "", vatMode: "none", discount: "0", bank: { name: "Test", accountName: "Example", accountNumber: "0012345678", branch: "" }, items: [{ productId: "201", quantity: "2", price: "8.50" }] };
  const originalFetch = globalThis.fetch;
  let upstream: unknown;
  let httpStatus = 200, requests = 0, documentWrites = 0;
  try {
    let d = await r.save(actor, raw);
    const draftId = d.id;
    await assert.rejects(r.refreshFlowStatus(actor, d.id, d.version), /เฉพาะใบที่ส่ง/);
    d = await r.submit(actor, d.id, d.version);
    await db().query("UPDATE receiving_documents SET mode='live',flow_id='123',flow_number='RI123',body=jsonb_set(body,'{catalogEnvironment}','\"sandbox\"') WHERE id=$1", [d.id]);
    Object.assign(process.env, { FLOW_MODE: "live", FLOW_BASE_URL: "https://openapi.flowaccount.com/test", FLOW_API_APPROVED: "true", FLOW_CLIENT_ID: "fixture-client", FLOW_CLIENT_SECRET: "fixture-secret", FLOW_SANDBOX_WRITE_APPROVED: "false" });
    d = await r.read(actor, d.id);
    const identity = { documentId: 123, documentSerial: "RI123", externalDocumentId: externalDocumentId(d.id), statusString: "approved" };
    upstream = { status: true, data: identity };
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/token")) return Response.json({ access_token: "fixture", token_type: "bearer", expires_in: 3600 });
      if (options?.method && options.method !== "GET") documentWrites++;
      assert.equal(String(url), "https://openapi.flowaccount.com/test/purchases/123");
      requests++;
      if (upstream instanceof Error) throw upstream;
      return Response.json(upstream, { status: httpStatus });
    };
    const refresh = async (user = actor) => { await db().query("DELETE FROM flow_request_log"); return r.refreshFlowStatus(user, d.id, d.version); };
    d = await refresh();
    assert.equal(d.flow_document_status, "active");
    assert.equal(d.flow_connection_key, purchaseConnectionKey());
    assert.equal((await r.dailyReport(actor, raw.date)).total, "17.00");
    upstream = { status: true, data: { ...identity, statusString: "void" } };
    d = await refresh();
    assert.equal(d.status, "synced");
    assert.equal(d.flow_document_status, "cancelled");
    assert.equal(d.totals.total, "17.00");
    const cancelled = await r.dailyReport(actor, raw.date);
    assert.equal(cancelled.total, "0.00"); assert.equal(cancelled.syncedTotal, "0.00");
    assert.equal(cancelled.excludedCount, 1); assert.equal(cancelled.products.length, 0);
    assert.equal(cancelled.receipts.length, 1);
    assert.equal((await r.list(actor, "", "cancelled")).length, 1);
    assert.equal((await r.list(actor, "", "synced")).length, 0);
    for (const [body, status] of [[new Error("timeout"), 200], [{ status: false }, 401], [{ status: false }, 403], [{ status: false }, 404], [{ status: false }, 429], [{ status: false }, 500], [{ status: true, data: { ...identity, externalDocumentId: "other" } }, 200]] as const) {
      upstream = body; httpStatus = status;
      await assert.rejects(refresh());
      assert.deepEqual(await r.read(actor, d.id), d);
    }
    httpStatus = 200; upstream = { status: true, data: identity };
    d = await refresh();
    assert.equal((await r.dailyReport(actor, raw.date)).total, "17.00");
    upstream = { status: true, data: { ...identity, statusString: "awaiting", isDelete: true } };
    d = await refresh();
    assert.equal(d.flow_document_status, "deleted");
    assert.equal((await r.dailyReport(actor, raw.date)).total, "0.00");
    upstream = { status: true, data: identity };
    d = await refresh();
    upstream = { status: false, code: 190000 }; httpStatus = 404;
    d = await refresh();
    assert.equal(d.flow_document_status, "deleted");
    assert.equal((await r.dailyReport(actor, raw.date)).total, "0.00");
    process.env.FLOW_CLIENT_ID = "another-company";
    await assert.rejects(refresh(), /บริษัทเดิม/);
    assert.deepEqual(await r.read(actor, d.id), d);
    process.env.FLOW_CLIENT_ID = "fixture-client";
    upstream = { status: true, data: identity }; httpStatus = 200;
    const before = requests;
    await assert.rejects(r.refreshFlowStatus({ ...actor, company: "other" }, d.id, d.version), /ไม่พบ/);
    process.env.FLOW_ENVIRONMENT = "production";
    await assert.rejects(r.refreshFlowStatus(actor, d.id, d.version), /ไม่พบ/);
    process.env.FLOW_ENVIRONMENT = "sandbox";
    assert.equal(requests, before);
    await db().query("UPDATE memberships SET active=false WHERE identity='admin'");
    await assert.rejects(refresh(), /เพิกถอน/);
    await db().query("UPDATE memberships SET active=true WHERE identity='admin'");
    await db().query("DELETE FROM flow_request_log");
    const parallel = await Promise.allSettled([r.refreshFlowStatus(actor, d.id, d.version), r.refreshFlowStatus(actor, d.id, d.version)]);
    assert.equal(parallel.filter(p => p.status === "fulfilled").length, 1);
    d = await r.read(actor, d.id);
    await assert.rejects(r.save(actor, raw, d.id, d.version));
    assert.equal((await db().query("SELECT count(*)::int AS n FROM submission_attempts WHERE document_id=$1", [draftId])).rows[0].n, 1);
    assert.ok((await r.history(actor, d.id)).some(event => event.action === "flow_status_checked"));
    assert.equal(documentWrites, 0);
  } finally { globalThis.fetch = originalFetch; await db().end(); await socket.stop(); await memory.close(); }
});
