import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { paymentInput, paymentCapabilities } from "../lib/payments/model";
import {
  inspectPaymentFile,
  MAX_PAYMENT_FILE_BYTES,
} from "../lib/payments/storage";
import type { Actor } from "../lib/model";
register("../scripts/server-cli-loader.mjs", import.meta.url);
const raw = {
  recipientName: "สมชาย ทดสอบ",
  bankName: "กสิกรไทย",
  accountNumber: "0123456789",
  amount: "3034.70",
  description: "จ่ายค่าวัสดุ",
};
const pdf = Buffer.from("%PDF-1.7\nminimal synthetic test only");
test("payment validation retains leading zero and rejects excess precision, source injection and unsafe files", () => {
  assert.equal(paymentInput.parse(raw).accountNumber, "0123456789");
  for (const amount of ["0", "-1", "1.001", "1e3"])
    assert.equal(paymentInput.safeParse({ ...raw, amount }).success, false);
  assert.equal(
    paymentInput.safeParse({ ...raw, sourceDocumentId: "unapproved" }).success,
    false,
  );
  assert.equal(inspectPaymentFile(pdf, "../bill.pdf").mime, "application/pdf");
  assert.throws(() =>
    inspectPaymentFile(Buffer.from("<html>not pdf</html>"), "fake.pdf"),
  );
  assert.throws(() =>
    inspectPaymentFile(new Uint8Array(MAX_PAYMENT_FILE_BYTES + 1), "big.png"),
  );
  const p = { createdBy: "owner", status: "pending" } as Parameters<
    typeof paymentCapabilities
  >[0];
  assert.equal(
    paymentCapabilities(p, { id: "owner", role: "editor" }).canConfirmPaid,
    false,
  );
  assert.equal(
    paymentCapabilities(p, { id: "owner", role: "sender" }).canConfirmPaid,
    false,
  );
});
test("payment service persists private files, enforces scopes/versions, and atomically confirms with idempotency and disabled LINE", async () => {
  const memory = await PGlite.create();
  const previous = {
    FLOW_MODE: process.env.FLOW_MODE,
    FLOW_ENVIRONMENT: process.env.FLOW_ENVIRONMENT,
  };
  process.env.FLOW_MODE = "mock";
  process.env.FLOW_ENVIRONMENT = "sandbox";
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec(
      "INSERT INTO companies VALUES('payments-test','Test'),('payments-other','Other'); INSERT INTO profiles(identity) VALUES('owner'),('other-owner'),('admin'),('sender'),('foreign-admin'); INSERT INTO memberships(identity,company_id,role) VALUES('owner','payments-test','editor'),('other-owner','payments-test','editor'),('admin','payments-test','admin'),('sender','payments-test','sender'),('foreign-admin','payments-other','admin')",
    );
    const pool = {
      connect: async () => ({
        query: (sql: string, values?: unknown[]) => memory.query(sql, values),
        release: () => {},
      }),
    } as unknown as Pool;
    const { PaymentService } = await import("../lib/payments/service");
    const service = new PaymentService(pool);
    const owner: Actor = {
      id: "owner",
      company: "payments-test",
      role: "editor",
    };
    const admin: Actor = { ...owner, id: "admin", role: "admin" };
    const other: Actor = { ...owner, id: "other-owner" };
    const foreign: Actor = {
      id: "foreign-admin",
      company: "payments-other",
      role: "admin",
    };
    let created = await service.create(owner, raw, "create-key-0001");
    const id = created.payment.id;
    assert.equal(created.payment.amount, "3034.70");
    assert.equal(created.payment.accountNumber, "0123456789");
    assert.deepEqual(
      await service.create(owner, raw, "create-key-0001"),
      created,
    );
    await assert.rejects(
      service.create(owner, { ...raw, amount: "1" }, "create-key-0001"),
      /ข้อมูลอื่น/,
    );
    await assert.rejects(
      service.create(
        { ...owner, id: "sender", role: "sender" },
        raw,
        "create-sender-key",
      ),
      /ไม่มีสิทธิ์/,
    );
    await assert.rejects(service.detail(other, id), /ไม่พบ/);
    await assert.rejects(service.detail(foreign, id), /ไม่พบ/);
    const support = await service.upload(
      owner,
      id,
      "supporting",
      "invoice.pdf",
      pdf,
    );
    assert.deepEqual(
      (await service.download(owner, id, support.attachment.id)).bytes,
      pdf,
    );
    await assert.rejects(
      service.download(other, id, support.attachment.id),
      /ไม่พบ/,
    );
    await assert.rejects(
      service.update(owner, id, { ...raw, version: 99 }),
      /เปลี่ยนแล้ว/,
    );
    created = await service.update(owner, id, {
      ...raw,
      version: 1,
      description: "updated",
    });
    assert.equal(created.payment.version, 2);
    const submitted = await service.transition(
      owner,
      id,
      "submit",
      { version: 2 },
      "submit-key-0001",
    );
    assert.equal(submitted.payment.status, "pending");
    assert.deepEqual(
      await service.transition(
        owner,
        id,
        "submit",
        { version: 2 },
        "submit-key-0001",
      ),
      submitted,
    );
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox",
        )
      ).rows[0].state,
      "disabled",
    );
    await assert.rejects(
      service.upload(owner, id, "supporting", "later.pdf", pdf),
      /ไม่มีสิทธิ์/,
    );
    await assert.rejects(
      service.transition(
        owner,
        id,
        "confirm-paid",
        {
          version: 3,
          slipAttachmentId: support.attachment.id,
          paidAt: new Date().toISOString(),
          acknowledged: true,
        },
        "confirm-owner-key",
      ),
      /ไม่มีสิทธิ์/,
    );
    await assert.rejects(
      service.transition(
        admin,
        id,
        "confirm-paid",
        {
          version: 3,
          slipAttachmentId: support.attachment.id,
          paidAt: new Date().toISOString(),
          acknowledged: true,
        },
        "confirm-invalid-slip",
      ),
      /สลิป/,
    );
    assert.equal((await service.detail(admin, id)).payment.status, "pending");
    const slip = await service.upload(admin, id, "slip", "transfer.pdf", pdf);
    // A lost upload response can be retried without consuming another file slot.
    for (let attempt = 0; attempt < 6; attempt++)
      assert.deepEqual(
        await service.upload(admin, id, "slip", "transfer.pdf", pdf),
        slip,
      );
    assert.equal(
      (
        await memory.query<{ n: number }>(
          "SELECT count(*)::int n FROM payment_attachments WHERE payment_id=$1 AND type='slip'",
          [id],
        )
      ).rows[0].n,
      1,
    );
    const confirmation = {
      version: 3,
      slipAttachmentId: slip.attachment.id,
      paidAt: new Date(Date.now() - 1000).toISOString(),
      acknowledged: true,
    };
    await memory.exec(
      "CREATE FUNCTION fail_payment_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='confirm-paid' THEN RAISE EXCEPTION 'simulated_audit_failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER payment_test_failure BEFORE INSERT ON payment_events FOR EACH ROW EXECUTE FUNCTION fail_payment_event();",
    );
    await assert.rejects(
      service.transition(
        admin,
        id,
        "confirm-paid",
        confirmation,
        "confirm-key-0001",
      ),
      /simulated_audit_failure/,
    );
    assert.equal((await service.detail(admin, id)).payment.status, "pending");
    assert.equal(
      (
        await memory.query<{ n: number }>(
          "SELECT count(*)::int n FROM payment_outbox WHERE event_type='paid'",
        )
      ).rows[0].n,
      0,
    );
    await memory.exec(
      "DROP TRIGGER payment_test_failure ON payment_events; DROP FUNCTION fail_payment_event();",
    );
    const paid = await service.transition(
      admin,
      id,
      "confirm-paid",
      confirmation,
      "confirm-key-0001",
    );
    assert.equal(paid.payment.status, "paid");
    assert.equal(paid.payment.paidBy, "admin");
    assert.deepEqual(
      await service.transition(
        admin,
        id,
        "confirm-paid",
        confirmation,
        "confirm-key-0001",
      ),
      paid,
    );
    await assert.rejects(
      service.transition(
        admin,
        id,
        "confirm-paid",
        confirmation,
        "confirm-key-0002",
      ),
      /เปลี่ยนแล้ว/,
    );
    assert.equal(
      (
        await memory.query<{ n: number }>(
          "SELECT count(*)::int n FROM payment_events WHERE action='confirm-paid'",
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (await service.list(owner, { status: "paid" })).items[0].id,
      id,
    );
    assert.equal((await service.list(other, {})).items.length, 0);
    assert.equal(
      (await service.list(admin, { scope: "company" })).items.length,
      1,
    );
    await assert.rejects(
      service.update(owner, id, { ...raw, version: 4 }),
      /แก้ไขได้เฉพาะ/,
    );
    await memory.exec(
      "UPDATE memberships SET active=false WHERE identity='owner' AND company_id='payments-test'",
    );
    await assert.rejects(
      service.download(owner, id, slip.attachment.id),
      /สิทธิ์ผู้ใช้เปลี่ยน/,
    );
    const second = await service.create(other, raw, "create-key-0002");
    await memory.query(
      "INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id) VALUES('payments-test','mock','mock',true,'Ctest-group')",
    );
    const sent2 = await service.transition(
      other,
      second.payment.id,
      "submit",
      { version: 1 },
      "submit-key-0002",
    );
    const queued = (
      await memory.query<{
        state: string;
        destination: string;
        payload: Record<string, string>;
      }>(
        "SELECT state,destination,payload FROM payment_outbox WHERE payment_id=$1",
        [second.payment.id],
      )
    ).rows[0];
    assert.equal(queued.state, "queued");
    assert.equal(queued.destination, "Ctest-group");
    assert.equal(queued.payload.accountNumber, "0123456789");
    assert.equal(queued.payload.amount, "3034.70");
    const returned = await service.transition(
      admin,
      second.payment.id,
      "return",
      { version: sent2.payment.version, reason: "แก้ชื่อ" },
    );
    assert.equal(returned.payment.status, "returned");
    const cancelled = await service.transition(
      other,
      second.payment.id,
      "cancel",
      { version: returned.payment.version, reason: "ยกเลิกคำขอ" },
    );
    assert.equal(cancelled.payment.status, "cancelled");
    const sourceId = "11111111-1111-4111-8111-111111111101";
    const sourceId2 = "11111111-1111-4111-8111-111111111102";
    const sourceBody = {
      catalogEnvironment: "mock",
      reference: "CK-SOURCE-001",
      bank: {
        name: raw.bankName,
        accountName: raw.recipientName,
        accountNumber: raw.accountNumber,
      },
    };
    for (const sourceIdValue of [sourceId, sourceId2])
      await memory.query(
        "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_document_status) VALUES($1,'payments-test','synced',1,$2,'{}',3034.70,0,3034.70,'mock','other-owner','other-owner','active')",
        [sourceIdValue, JSON.stringify(sourceBody)],
      );
    const source = await service.sourceDetail(other, sourceId);
    assert.equal(source.amount, "3034.70");
    assert.equal(source.sourceVersion, 1);
    await assert.rejects(service.sourceDetail(foreign, sourceId), /ไม่พบบิล/);
    await assert.rejects(
      service.sourceDetail(
        { ...other, id: "sender", role: "sender" },
        sourceId,
      ),
      /ไม่พบบิล/,
    );
    await assert.rejects(
      service.create(
        other,
        { ...raw, amount: "1", sourceDocumentId: sourceId },
        "source-mismatch-01",
      ),
      /ไม่ตรง/,
    );
    const linked = await service.create(
      other,
      { ...raw, sourceDocumentId: sourceId },
      "source-create-001",
    );
    assert.equal(linked.payment.sourceDocumentId, sourceId);
    assert.equal(linked.payment.sourceReference, "CK-SOURCE-001");
    await assert.rejects(
      service.create(
        admin,
        { ...raw, sourceDocumentId: sourceId },
        "source-duplicate-001",
      ),
      /มีคำขอจ่าย/,
    );
    await assert.rejects(
      service.update(other, linked.payment.id, {
        ...raw,
        amount: "1",
        version: 1,
      }),
      /ต้องใช้ชื่อ/,
    );
    const linkedSent = await service.transition(
      other,
      linked.payment.id,
      "submit",
      { version: 1 },
      "source-submit-001",
    );
    const linkedSlip = await service.upload(
      admin,
      linked.payment.id,
      "slip",
      "linked.pdf",
      pdf,
    );
    await service.transition(
      admin,
      linked.payment.id,
      "confirm-paid",
      {
        version: linkedSent.payment.version,
        slipAttachmentId: linkedSlip.attachment.id,
        paidAt: new Date().toISOString(),
        acknowledged: true,
      },
      "source-confirm-001",
    );
    await assert.rejects(
      service.create(
        other,
        { ...raw, sourceDocumentId: sourceId },
        "source-duplicate-paid",
      ),
      /มีคำขอจ่าย/,
    );
    const changed = await service.create(
      other,
      { ...raw, sourceDocumentId: sourceId2 },
      "source-create-002",
    );
    await memory.query(
      "UPDATE receiving_documents SET flow_document_status='cancelled' WHERE id=$1",
      [sourceId2],
    );
    await assert.rejects(
      service.transition(
        other,
        changed.payment.id,
        "submit",
        { version: 1 },
        "source-cancelled-submit",
      ),
      /ใช้งานอยู่/,
    );
    await memory.query(
      "UPDATE receiving_documents SET flow_document_status='active' WHERE id=$1",
      [sourceId2],
    );
    const changedSent = await service.transition(
      other,
      changed.payment.id,
      "submit",
      { version: 1 },
      "source-submit-002",
    );
    const changedSlip = await service.upload(
      admin,
      changed.payment.id,
      "slip",
      "changed.pdf",
      pdf,
    );
    await memory.query(
      "UPDATE receiving_documents SET version=version+1,total=4000 WHERE id=$1",
      [sourceId2],
    );
    await assert.rejects(
      service.transition(
        admin,
        changed.payment.id,
        "confirm-paid",
        {
          version: changedSent.payment.version,
          slipAttachmentId: changedSlip.attachment.id,
          paidAt: new Date().toISOString(),
          acknowledged: true,
        },
        "source-confirm-changed",
      ),
      /ต้นทางเปลี่ยน/,
    );
    assert.equal(
      (await service.detail(admin, changed.payment.id)).payment.status,
      "pending",
    );
    process.env.FLOW_MODE = "live";
    process.env.FLOW_ENVIRONMENT = "sandbox";
    await assert.rejects(service.detail(admin, id), /ไม่พบ/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await memory.close();
  }
});
