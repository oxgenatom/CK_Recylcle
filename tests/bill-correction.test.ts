import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Pool } from "pg";
import type { Actor, Snapshot } from "../lib/model";
import { mockProducts, mockSuppliers } from "../lib/flowaccount/core";
import { calculate } from "../lib/money";
import {
  canCorrectReturnedBill,
  canSubmitBillCorrection,
} from "../lib/payments/bill-correction-model";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("bill correction permissions allow company admins and owners only for returned linked bills", () => {
  const row = {
    created_by: "owner",
    status: "returned",
    version: 4,
    source_document_id: "receipt",
    source_snapshot: {},
  };
  const admin = { id: "admin", role: "admin" };
  assert.equal(canCorrectReturnedBill(row, admin), true);
  assert.equal(
    canCorrectReturnedBill(row, { id: "owner", role: "editor" }),
    true,
  );
  for (const actor of [
    { id: "other", role: "editor" },
    { id: "owner", role: "viewer" },
    { id: "owner", role: "sender" },
  ]) {
    assert.equal(canCorrectReturnedBill(row, actor), false);
    assert.equal(
      canSubmitBillCorrection(
        { ...row, source_snapshot: { billCorrection: { state: "pending" } } },
        actor,
      ),
      false,
    );
  }
  for (const status of ["draft", "pending", "paid", "cancelled"])
    assert.equal(canCorrectReturnedBill({ ...row, status }, admin), false);
  assert.equal(
    canCorrectReturnedBill({ ...row, source_document_id: null }, admin),
    false,
  );
  assert.equal(canSubmitBillCorrection(row, admin), false);
  assert.equal(
    canSubmitBillCorrection(
      {
        ...row,
        source_snapshot: {
          billCorrection: { state: "synced", syncedPaymentVersion: 4 },
        },
      },
      admin,
    ),
    true,
  );
  assert.equal(
    canSubmitBillCorrection(
      {
        ...row,
        version: 5,
        source_snapshot: {
          billCorrection: { state: "synced", syncedPaymentVersion: 4 },
        },
      },
      admin,
    ),
    false,
  );
});

async function checkBillCorrection(correctorRole: string) {
  const previous = { ...process.env };
  Object.assign(process.env, {
    FLOW_MODE: "live",
    FLOW_ENVIRONMENT: "sandbox",
    CK_MULTI_TENANT_ENABLED: "false",
    FLOW_BASE_URL: "https://openapi.flowaccount.com/test",
    FLOW_API_APPROVED: "true",
    FLOW_SANDBOX_WRITE_APPROVED: "true",
    FLOW_CLIENT_ID: "fixture-client",
    FLOW_CLIENT_SECRET: "fixture-secret",
  });
  const memory = await PGlite.create();
  for (const name of (await readdir("migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await memory.exec(await readFile("migrations/" + name, "utf8"));
  const socket = new PGLiteSocketServer({
    db: memory,
    host: "127.0.0.1",
    port: 54352,
    maxConnections: 1,
  });
  await socket.start();
  const pool = new Pool({
    connectionString: "postgres://postgres@127.0.0.1:54352/postgres",
    max: 1,
  });
  const { PaymentService } = await import("../lib/payments/service");
  const { BillCorrectionService } =
    await import("../lib/payments/bill-correction");
  const { BillItemsSyncError } = await import("../lib/flowaccount/bill-items");
  const { purchaseConnectionKey } =
    await import("../lib/flowaccount/document-status");
  const owner: Actor = { id: "owner", company: "correction", role: "editor" };
  const admin: Actor = { ...owner, id: "admin", role: "admin" };
  const corrector = correctorRole === "admin" ? admin : owner;
  const sourceId = randomUUID();
  const body: Snapshot = {
    supplierId: mockSuppliers[0].id,
    supplier: mockSuppliers[0],
    buyer: "Owner",
    date: "2026-12-26",
    reference: "ME-20261226-01",
    notes: "Keep me",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    catalogEnvironment: "sandbox",
    bank: {
      name: "Test Bank",
      accountName: "Test Account",
      accountNumber: "0012345678",
      branch: "",
    },
    items: [
      {
        productId: mockProducts[0].id,
        product: mockProducts[0],
        quantity: "1",
        price: "100",
      },
    ],
  };
  let syncCalls = 0,
    mode = "uncertain",
    paymentId = "",
    version = 0;
  const fakeSync: typeof import("../lib/flowaccount/bill-items").syncFlowBillItems =
    async (target, env, hooks) => {
      syncCalls++;
      assert.equal(target.flowId, "123");
      assert.equal(target.flowNumber, "RI-SAME");
      assert.equal(target.documentId, sourceId);
      assert.equal(env.FLOW_ENVIRONMENT, "sandbox");
      assert.equal(target.after.items[0].productId, mockProducts[1].id);
      assert.equal(calculate(target.before).total, "100.00");
      assert.equal(calculate(target.after).total, "30.86");
      if (syncCalls === 2) assert.equal(target.recovery?.beforeGuard, "before");
      await hooks.beforeWrite({
        beforeGuard: "before",
        afterGuard: "after",
        remarks: "Keep me",
      });
      const detail = await service.detail(owner, paymentId);
      assert.equal(detail.capabilities.canEdit, false);
      assert.equal(detail.capabilities.canSubmit, false);
      assert.equal(detail.capabilities.canCancel, false);
      await assert.rejects(
        service.submit(owner, paymentId, { version }, randomUUID()),
        /กำลังแก้บิล/,
      );
      await assert.rejects(
        corrections.discard(owner, paymentId, version),
        /ยกเลิกการแก้บิลไม่ได้/,
      );
      if (mode === "uncertain")
        throw new BillItemsSyncError("timeout", "ตรวจผลบิล", true);
      return { kind: "synced", flowNumber: "RI-SAME" };
    };
  const service = new PaymentService(pool, undefined, fakeSync);
  const corrections = new BillCorrectionService(pool, fakeSync);
  const input = {
    recipientName: body.bank!.accountName,
    bankName: body.bank!.name,
    accountNumber: body.bank!.accountNumber,
    amount: "100.00",
    description: "Test",
  };
  try {
    await pool.query(
      "INSERT INTO companies(id,name) VALUES('correction','Test'),('other','Other'); INSERT INTO profiles(identity) VALUES('owner'),('admin'),('other'),('foreign-admin'); INSERT INTO memberships(identity,company_id,role) VALUES('owner','correction','editor'),('admin','correction','admin'),('other','correction','editor'),('owner','other','editor'),('foreign-admin','other','admin')",
    );
    const totals = calculate(body);
    await pool.query(
      "INSERT INTO receiving_documents(id,company_id,status,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_id,flow_number,flow_document_status,flow_connection_key) VALUES($1,'correction','synced',$2,$3,100,0,100,'live','owner','owner','123','RI-SAME','active',$4)",
      [
        sourceId,
        JSON.stringify(body),
        JSON.stringify(totals),
        purchaseConnectionKey(process.env),
      ],
    );
    await pool.query(
      "INSERT INTO master_cache(company_id,mode,kind,data) VALUES('correction','live','catalog:sandbox',$1)",
      [JSON.stringify({ products: mockProducts })],
    );
    const created = await service.create(
      owner,
      { ...input, sourceDocumentId: sourceId },
      randomUUID(),
    );
    paymentId = created.payment.id;
    const initialKey = randomUUID();
    let sent = await service.submit(
      owner,
      paymentId,
      { version: 1 },
      initialKey,
    );
    await assert.rejects(
      corrections.stage(owner, paymentId, {
        version: sent.payment.version,
        sourceVersion: 1,
        items: [],
        reason: "Fix",
      }),
    );
    const returned = await service.transition(admin, paymentId, "return", {
      version: sent.payment.version,
      reason: "Wrong product",
    });
    version = returned.payment.version;
    const correctedItems = [
      { productId: mockProducts[1].id, quantity: "2.5", price: "12.3456" },
    ];
    const stage = {
      version,
      sourceVersion: 1,
      items: correctedItems,
      reason: "แก้สินค้าและราคา",
    };
    for (const invalid of [
      { ...stage, sourceVersion: 5 },
      { ...stage, version: version - 1 },
      { ...stage, company: "other" },
      { ...stage, reason: " " },
      { ...stage, items: [{ ...correctedItems[0], quantity: "0" }] },
      { ...stage, items: [{ ...correctedItems[0], productId: "999999" }] },
      { ...stage, items: [{ ...correctedItems[0], price: "-1" }] },
    ])
      await assert.rejects(corrections.stage(owner, paymentId, invalid));
    await assert.rejects(
      corrections.stage({ ...owner, id: "other" }, paymentId, stage),
      /ไม่พบ/,
    );
    await assert.rejects(
      corrections.stage({ ...owner, company: "other" }, paymentId, stage),
      /ไม่พบ/,
    );
    await assert.rejects(
      corrections.stage(
        { id: "foreign-admin", company: "other", role: "admin" },
        paymentId,
        stage,
      ),
      /ไม่พบ/,
    );
    process.env.FLOW_ENVIRONMENT = "production";
    await assert.rejects(corrections.view(admin, paymentId), /ไม่พบ/);
    process.env.FLOW_ENVIRONMENT = "sandbox";
    assert.equal((await corrections.view(admin, paymentId))?.canEdit, true);
    assert.equal(
      (await service.detail(admin, paymentId)).capabilities.canEdit,
      false,
    );
    assert.equal(
      (await service.detail(admin, paymentId)).capabilities.canSubmit,
      false,
    );
    await assert.rejects(
      service.submit(admin, paymentId, { version }, randomUUID()),
      /ไม่มีสิทธิ์/,
    );
    await assert.rejects(
      service.update(admin, paymentId, { ...input, version }),
      /ของตนเอง/,
    );
    if (correctorRole === "admin") {
      await pool.query(
        "UPDATE memberships SET role='editor' WHERE company_id='correction' AND identity='admin'",
      );
      await assert.rejects(
        corrections.stage(admin, paymentId, stage),
        /สิทธิ์ผู้ใช้เปลี่ยน/,
      );
      await pool.query(
        "UPDATE memberships SET role='admin' WHERE company_id='correction' AND identity='admin'",
      );
    }
    await corrections.stage(corrector, paymentId, stage);
    version++;
    assert.equal(
      (await service.detail(admin, paymentId)).capabilities.canSubmit,
      true,
    );
    assert.equal(
      (await service.detail(admin, paymentId)).capabilities.canEdit,
      false,
    );
    await assert.rejects(
      service.submit(owner, paymentId, { version }, initialKey),
      /Idempotency-Key/,
    );
    assert.equal(syncCalls, 0);
    const staged = await corrections.view(owner, paymentId);
    const savedClientId = process.env.FLOW_CLIENT_ID;
    process.env.FLOW_CLIENT_ID = "changed-connection";
    await assert.rejects(
      service.submit(corrector, paymentId, { version }, randomUUID()),
      /การเชื่อมต่อ FlowAccount เปลี่ยน/,
    );
    process.env.FLOW_CLIENT_ID = savedClientId;
    assert.equal(syncCalls, 0);
    assert.equal(staged?.totals.total, "30.86");
    assert.equal(staged?.originalTotals.total, "100.00");
    assert.equal(
      (await service.detail(owner, paymentId)).payment.amount,
      "100.00",
    );
    await assert.rejects(
      service.transition(
        corrector,
        paymentId,
        "submit",
        { version },
        randomUUID(),
      ),
      /ส่งแก้บิลเดิม/,
    );
    const key = randomUUID();
    await assert.rejects(
      service.submit(corrector, paymentId, { version }, key),
      /ตรวจผลบิล/,
    );
    assert.equal((await corrections.view(owner, paymentId))?.canEdit, false);
    await assert.rejects(
      corrections.stage(owner, paymentId, { ...stage, version }),
      /ตรวจผลแก้บิล/,
    );
    await assert.rejects(
      service.transition(admin, paymentId, "cancel", {
        version,
        reason: "Cancel",
      }),
      /FlowAccount/,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT total::text FROM receiving_documents WHERE id=$1",
          [sourceId],
        )
      ).rows[0].total,
      "100.00",
    );
    assert.equal(
      (await service.detail(owner, paymentId)).payment.status,
      "returned",
    );
    mode = "success";
    sent = await service.submit(corrector, paymentId, { version }, key);
    assert.equal(sent.payment.status, "pending");
    assert.equal(sent.payment.amount, "30.86");
    assert.equal(sent.payment.sourceVersion, 2);
    assert.deepEqual(
      await service.submit(corrector, paymentId, { version }, key),
      sent,
    );
    assert.equal(syncCalls, 2);
    const receipt = (
      await pool.query("SELECT * FROM receiving_documents WHERE id=$1", [
        sourceId,
      ])
    ).rows[0];
    assert.equal(receipt.flow_id, "123");
    assert.equal(receipt.flow_number, "RI-SAME");
    assert.equal(receipt.body.reference, body.reference);
    assert.equal(receipt.body.notes, body.notes);
    assert.equal(receipt.body.items[0].productId, mockProducts[1].id);
    assert.equal(receipt.totals.total, "30.86");
    assert.equal(receipt.total, "30.86");
    assert.equal(receipt.updated_by, corrector.id);
    assert.equal(sent.payment.createdBy, owner.id);
    const correctedEvents = (
      await pool.query(
        "SELECT actor FROM payment_events WHERE payment_id=$1 AND action IN('bill-items-staged','bill-items-synced') ORDER BY id",
        [paymentId],
      )
    ).rows;
    assert.deepEqual(
      correctedEvents.map((e) => e.actor),
      [corrector.id, corrector.id],
    );
    assert.equal(
      (await pool.query("SELECT count(*)::int AS n FROM receiving_documents"))
        .rows[0].n,
      1,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM payment_events WHERE action='bill-items-synced'",
        )
      ).rows[0].n,
      1,
    );
    const notified = (
      await pool.query(
        "SELECT payload FROM payment_outbox WHERE payment_id=$1 AND payment_version=$2",
        [paymentId, sent.payment.version],
      )
    ).rows[0].payload;
    assert.equal(notified.amount, "30.86");
    // A later return can stage and discard another change without touching the receipt.
    const again = await service.transition(admin, paymentId, "return", {
      version: sent.payment.version,
      reason: "Again",
    });
    assert.equal(
      (await service.detail(admin, paymentId)).capabilities.canSubmit,
      false,
    );
    await pool.query(
      "UPDATE receiving_documents SET version=version+1,flow_checked_at=now() WHERE id=$1",
      [sourceId],
    );
    assert.equal((await corrections.view(owner, paymentId))?.canEdit, true);
    await corrections.stage(corrector, paymentId, {
      ...stage,
      version: again.payment.version,
      sourceVersion: 3,
      items: [{ ...correctedItems[0], quantity: "3" }],
    });
    await corrections.discard(corrector, paymentId, again.payment.version + 1);
    assert.equal((await corrections.view(owner, paymentId))?.state, "none");
    assert.equal(
      (await service.detail(owner, paymentId)).payment.amount,
      "30.86",
    );
    await pool.query(
      "UPDATE payment_requests SET status='cancelled' WHERE id=$1",
      [paymentId],
    );
    assert.equal((await corrections.view(owner, paymentId))?.canEdit, false);
    await assert.rejects(
      corrections.stage(corrector, paymentId, {
        ...stage,
        version: again.payment.version + 2,
        sourceVersion: 3,
      }),
      /ส่งกลับแก้ไข/,
    );
  } finally {
    await pool.end();
    await socket.stop();
    await memory.close();
    for (const key of Object.keys(process.env))
      if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
}
for (const correctorRole of ["owner", "admin"]) {
  test(`${correctorRole} corrects returned bills, freezes uncertain writes, recovers atomically and notifies the new amount once`, () =>
    checkBillCorrection(correctorRole));
}
