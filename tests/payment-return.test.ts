import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import type { Actor } from "../lib/model";

register("../scripts/server-cli-loader.mjs", import.meta.url);

test("returned linked payment corrects bank details, preserves source checks and uses corrections through payment and reporting", async () => {
  const memory = await PGlite.create();
  const oldMode = process.env.FLOW_MODE;
  process.env.FLOW_MODE = "mock";
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec(
      "INSERT INTO companies VALUES('return-test','Test'); INSERT INTO profiles(identity) VALUES('employee'),('other-employee'),('admin'); INSERT INTO memberships(identity,company_id,role) VALUES('employee','return-test','editor'),('other-employee','return-test','editor'),('admin','return-test','admin')",
    );
    const query = async (sql: string, values?: unknown[]) => {
      const result = await memory.query<Record<string, any>>(sql, values);
      return {
        ...result,
        rowCount: result.rows.length || result.affectedRows || 0,
      };
    };
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as Pool;
    const { PaymentService } = await import("../lib/payments/service");
    const { readDailySummary } =
      await import("../lib/payments/summary-service");
    const service = new PaymentService(pool);
    const owner: Actor = {
      id: "employee",
      company: "return-test",
      role: "editor",
    };
    const admin: Actor = { ...owner, id: "admin", role: "admin" };
    const sourceId = randomUUID();
    const raw = {
      recipientName: "ผู้รับทดสอบ",
      bankName: "ธนาคารทดสอบ",
      accountNumber: "0012345678",
      amount: "100.10",
      description: "ทดสอบแก้เลขบัญชี",
    };
    const sourceBody = {
      reference: "RETURN-001",
      date: "2026-12-22",
      catalogEnvironment: "mock",
      bank: {
        name: raw.bankName,
        accountName: raw.recipientName,
        accountNumber: raw.accountNumber,
      },
    };
    await query(
      "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_id,flow_number,flow_document_status) VALUES($1,'return-test','synced',1,$2,'{}',100.10,0,100.10,'mock','employee','employee','123','RI-RETURN-001','active')",
      [sourceId, JSON.stringify(sourceBody)],
    );
    const created = await service.create(
      owner,
      { ...raw, sourceDocumentId: sourceId },
      randomUUID(),
    );
    const id = created.payment.id;
    const corrected = {
      ...raw,
      recipientName: "บัญชีรับเงินใหม่",
      bankName: "ธนาคารใหม่",
      accountNumber: "0098765432",
    };
    await assert.rejects(
      service.update(owner, id, { ...corrected, version: 1 }),
      /ต้องใช้ชื่อ/,
    );
    const sent = await service.transition(
      owner,
      id,
      "submit",
      { version: 1 },
      randomUUID(),
    );
    const returned = await service.transition(admin, id, "return", {
      version: sent.payment.version,
      reason: "เลขผิด",
    });
    const version = returned.payment.version;
    await assert.rejects(
      service.update({ ...owner, id: "other-employee" }, id, {
        ...corrected,
        version,
      }),
      /ไม่พบ/,
    );
    await assert.rejects(
      service.update(admin, id, { ...corrected, version }),
      /ของตนเอง/,
    );
    await assert.rejects(
      service.update(owner, id, { ...corrected, version: version - 1 }),
      /เปลี่ยนแล้ว/,
    );
    await assert.rejects(
      service.update(owner, id, {
        ...corrected,
        accountNumber: "abc",
        version,
      }),
    );
    for (const invalid of [{ recipientName: "   " }, { bankName: "   " }])
      await assert.rejects(
        service.update(owner, id, { ...corrected, ...invalid, version }),
      );
    for (const forbidden of [{ amount: "200" }])
      await assert.rejects(
        service.update(owner, id, { ...corrected, ...forbidden, version }),
        /ยอดเงิน/,
      );

    await memory.exec(
      "CREATE FUNCTION fail_account_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='updated' THEN RAISE EXCEPTION 'account_audit_failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_account_audit BEFORE INSERT ON payment_events FOR EACH ROW EXECUTE FUNCTION fail_account_audit();",
    );
    await assert.rejects(
      service.update(owner, id, { ...corrected, version }),
      /account_audit_failure/,
    );
    assert.equal(
      (await service.detail(owner, id)).payment.accountNumber,
      raw.accountNumber,
    );
    assert.equal((await service.detail(owner, id)).payment.version, version);
    await memory.exec(
      "DROP TRIGGER fail_account_audit ON payment_events; DROP FUNCTION fail_account_audit()",
    );

    const saved = await service.update(owner, id, { ...corrected, version });
    assert.equal(saved.payment.status, "returned");
    assert.equal(saved.payment.accountNumber, corrected.accountNumber);
    assert.equal(saved.payment.recipientName, corrected.recipientName);
    assert.equal(saved.payment.bankName, corrected.bankName);
    const detail = await service.detail(owner, id);
    const event = detail.events.find((e) => e.action === "updated")!;
    assert.equal(event.actor, owner.id);
    assert.deepEqual(event.detail.accountNumberChange, {
      from: raw.accountNumber,
      to: corrected.accountNumber,
    });
    const bankDetails = ({
      recipientName,
      bankName,
      accountNumber,
    }: typeof raw) => ({ recipientName, bankName, accountNumber });
    assert.deepEqual(event.detail.bankDetailsChange, {
      from: bankDetails(raw),
      to: bankDetails(corrected),
    });
    const stored = (
      await query("SELECT source_snapshot FROM payment_requests WHERE id=$1", [
        id,
      ])
    ).rows[0].source_snapshot;
    assert.equal(stored.accountNumber, raw.accountNumber);
    assert.deepEqual(stored.bankDetailsCorrection, {
      source: bankDetails(raw),
      corrected: bankDetails(corrected),
    });
    assert.deepEqual(
      (
        await query("SELECT body FROM receiving_documents WHERE id=$1", [
          sourceId,
        ])
      ).rows[0].body,
      sourceBody,
    );
    // Saving other fields again must retain the correction and still pass source validation.
    const updated = await service.update(owner, id, {
      ...corrected,
      description: "แนบรายละเอียดเพิ่ม",
      version: saved.payment.version,
    });

    await query("UPDATE receiving_documents SET version=2 WHERE id=$1", [
      sourceId,
    ]);
    await assert.rejects(
      service.transition(
        owner,
        id,
        "submit",
        { version: updated.payment.version },
        randomUUID(),
      ),
      /ต้นทางเปลี่ยน/,
    );
    await query(
      "UPDATE receiving_documents SET version=1,flow_document_status='cancelled' WHERE id=$1",
      [sourceId],
    );
    await assert.rejects(
      service.transition(
        owner,
        id,
        "submit",
        { version: updated.payment.version },
        randomUUID(),
      ),
      /ใช้งานอยู่/,
    );
    for (const field of ["accountName", "name", "accountNumber"] as const) {
      const changedSource = {
        ...sourceBody,
        bank: { ...sourceBody.bank, [field]: "0000000000" },
      };
      await query(
        "UPDATE receiving_documents SET flow_document_status='active',body=$2 WHERE id=$1",
        [sourceId, JSON.stringify(changedSource)],
      );
      await assert.rejects(
        service.transition(
          owner,
          id,
          "submit",
          { version: updated.payment.version },
          randomUUID(),
        ),
        /ต้นทางเปลี่ยน/,
      );
    }
    await query("UPDATE receiving_documents SET body=$2 WHERE id=$1", [
      sourceId,
      JSON.stringify(sourceBody),
    ]);
    for (const [column, field] of [
      ["recipient_name", "recipientName"],
      ["bank_name", "bankName"],
      ["account_number", "accountNumber"],
    ] as const) {
      await query(`UPDATE payment_requests SET ${column}=$2 WHERE id=$1`, [
        id,
        "0088888888",
      ]);
      await assert.rejects(
        service.transition(
          owner,
          id,
          "submit",
          { version: updated.payment.version },
          randomUUID(),
        ),
        /ต้นทางเปลี่ยน/,
      );
      await query(`UPDATE payment_requests SET ${column}=$2 WHERE id=$1`, [
        id,
        corrected[field],
      ]);
    }

    const resubmitted = await service.transition(
      owner,
      id,
      "submit",
      { version: updated.payment.version },
      randomUUID(),
    );
    assert.equal(resubmitted.payment.status, "pending");
    await assert.rejects(
      service.update(owner, id, {
        ...raw,
        version: resubmitted.payment.version,
      }),
      /แก้ไขได้เฉพาะ/,
    );
    const notification = (
      await query(
        "SELECT payload FROM payment_outbox WHERE payment_id=$1 AND payment_version=$2 AND event_type='submitted'",
        [id, resubmitted.payment.version],
      )
    ).rows[0];
    assert.equal(notification.payload.accountNumber, corrected.accountNumber);
    assert.equal(notification.payload.recipientName, corrected.recipientName);
    assert.equal(notification.payload.bankName, corrected.bankName);
    const summary = await readDailySummary(
      { query } as any,
      owner.company,
      { FLOW_MODE: "mock" },
      sourceBody.date,
    );
    const summaryText = JSON.stringify(summary.messages);
    assert.ok(summaryText.includes(corrected.accountNumber));
    assert.ok(!summaryText.includes(raw.accountNumber));
    for (const field of ["recipientName", "bankName"] as const) {
      assert.ok(summaryText.includes(corrected[field]));
      assert.ok(!summaryText.includes(raw[field]));
    }

    // A second return can correct the account again, including back to the original.
    const returnedAgain = await service.transition(admin, id, "return", {
      version: resubmitted.payment.version,
      reason: "แก้อีกครั้ง",
    });
    const restored = await service.update(owner, id, {
      ...raw,
      version: returnedAgain.payment.version,
    });
    const correctedAgain = await service.update(owner, id, {
      ...corrected,
      accountNumber: "0001122334",
      version: restored.payment.version,
    });
    const finalPending = await service.transition(
      owner,
      id,
      "submit",
      { version: correctedAgain.payment.version },
      randomUUID(),
    );
    const slip = await service.upload(
      admin,
      id,
      "slip",
      "test.pdf",
      Buffer.from("%PDF-1.4\n% synthetic only\n%%EOF"),
    );
    const paid = await service.transition(
      admin,
      id,
      "confirm-paid",
      {
        version: finalPending.payment.version,
        slipAttachmentId: slip.attachment.id,
        paidAt: new Date().toISOString(),
        acknowledged: true,
      },
      randomUUID(),
    );
    assert.equal(paid.payment.status, "paid");
    assert.equal(paid.payment.accountNumber, "0001122334");
    assert.equal(paid.payment.recipientName, corrected.recipientName);
    assert.equal(paid.payment.bankName, corrected.bankName);
    const paidNotification = (
      await query(
        "SELECT payload FROM payment_outbox WHERE payment_id=$1 AND event_type='paid'",
        [id],
      )
    ).rows[0];
    assert.equal(paidNotification.payload.accountNumber, "0001122334");
    assert.equal(
      paidNotification.payload.recipientName,
      corrected.recipientName,
    );
    assert.equal(paidNotification.payload.bankName, corrected.bankName);
    assert.equal(
      (
        await readDailySummary(
          { query } as any,
          owner.company,
          { FLOW_MODE: "mock" },
          sourceBody.date,
        )
      ).paidCount,
      1,
    );
    await assert.rejects(
      service.update(owner, id, {
        ...corrected,
        version: paid.payment.version,
      }),
      /แก้ไขได้เฉพาะ/,
    );
    // Account-only corrections saved by the previous production version still work.
    const legacySourceId = randomUUID();
    await query(
      "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_id,flow_number,flow_document_status) SELECT $1,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,'legacy-123','RI-LEGACY-001',flow_document_status FROM receiving_documents WHERE id=$2",
      [legacySourceId, sourceId],
    );
    const legacy = await service.create(
      owner,
      { ...raw, sourceDocumentId: legacySourceId },
      randomUUID(),
    );
    const legacySent = await service.transition(
      owner,
      legacy.payment.id,
      "submit",
      { version: legacy.payment.version },
      randomUUID(),
    );
    const legacyReturned = await service.transition(
      admin,
      legacy.payment.id,
      "return",
      { version: legacySent.payment.version, reason: "legacy correction" },
    );
    const legacyAccount = "0077777777";
    await query(
      "UPDATE payment_requests SET account_number=$2,version=version+1,source_snapshot=source_snapshot||$3::jsonb WHERE id=$1",
      [
        legacy.payment.id,
        legacyAccount,
        JSON.stringify({
          accountNumberCorrection: {
            sourceAccountNumber: raw.accountNumber,
            accountNumber: legacyAccount,
          },
        }),
      ],
    );
    const legacyResubmitted = await service.transition(
      owner,
      legacy.payment.id,
      "submit",
      { version: legacyReturned.payment.version + 1 },
      randomUUID(),
    );
    assert.equal(legacyResubmitted.payment.accountNumber, legacyAccount);
    const legacyReturnedAgain = await service.transition(
      admin,
      legacy.payment.id,
      "return",
      {
        version: legacyResubmitted.payment.version,
        reason: "แก้ชื่อและธนาคาร",
      },
    );
    const nameOnly = await service.update(owner, legacy.payment.id, {
      ...raw,
      accountNumber: legacyAccount,
      recipientName: corrected.recipientName,
      version: legacyReturnedAgain.payment.version,
    });
    const bankOnly = await service.update(owner, legacy.payment.id, {
      ...corrected,
      accountNumber: legacyAccount,
      version: nameOnly.payment.version,
    });
    const legacyFinal = await service.transition(
      owner,
      legacy.payment.id,
      "submit",
      { version: bankOnly.payment.version },
      randomUUID(),
    );
    assert.equal(legacyFinal.payment.recipientName, corrected.recipientName);
    assert.equal(legacyFinal.payment.bankName, corrected.bankName);
    assert.equal(legacyFinal.payment.accountNumber, legacyAccount);
  } finally {
    if (oldMode === undefined) delete process.env.FLOW_MODE;
    else process.env.FLOW_MODE = oldMode;
    await memory.close();
  }
});
