import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import type { Actor } from "../lib/model";
register("../scripts/server-cli-loader.mjs", import.meta.url);
test("returned live payment syncs its own bill before pending; uncertain results freeze edits and recover on retry", async () => {
  const memory = await PGlite.create();
  const previous = {
    FLOW_MODE: process.env.FLOW_MODE,
    FLOW_ENVIRONMENT: process.env.FLOW_ENVIRONMENT,
    CK_MULTI_TENANT_ENABLED: process.env.CK_MULTI_TENANT_ENABLED,
  };
  process.env.FLOW_MODE = "live";
  process.env.FLOW_ENVIRONMENT = "sandbox";
  process.env.CK_MULTI_TENANT_ENABLED = "false";
  try {
    for (const file of (await readdir("migrations"))
      .filter((x) => x.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + file, "utf8"));
    await memory.exec(
      "INSERT INTO companies(id,name) VALUES('bill-sync-test','Test'); INSERT INTO profiles(identity) VALUES('owner'),('other'),('admin'); INSERT INTO memberships(identity,company_id,role) VALUES('owner','bill-sync-test','editor'),('other','bill-sync-test','editor'),('admin','bill-sync-test','admin')",
    );
    const query = async (sql: string, values?: unknown[]) => {
      const r = await memory.query<Record<string, any>>(sql, values);
      return { ...r, rowCount: r.rows.length || r.affectedRows || 0 };
    };
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as Pool;
    const { PaymentService } = await import("../lib/payments/service");
    const { BillBankSyncError } =
      await import("../lib/flowaccount/payment-bank-note");
    const owner: Actor = {
        id: "owner",
        company: "bill-sync-test",
        role: "editor",
      },
      admin: Actor = { ...owner, id: "admin", role: "admin" };
    const original = {
      recipientName: "Original",
      bankName: "Bank",
      accountNumber: "0012345678",
      amount: "100.10",
      description: "Test",
    };
    const correction = {
      ...original,
      recipientName: "Corrected",
      bankName: "New Bank",
      accountNumber: "0098765432",
    };
    const sourceId = randomUUID(),
      sourceBody = {
        catalogEnvironment: "sandbox",
        reference: "SYNC-TEST",
        bank: {
          name: original.bankName,
          accountName: original.recipientName,
          accountNumber: original.accountNumber,
        },
        notes: "Keep original note",
      };
    await query(
      "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_id,flow_number,flow_document_status) VALUES($1,'bill-sync-test','synced',1,$2,'{}',100.10,0,100.10,'live','owner','owner','123','RI-TEST','active')",
      [sourceId, JSON.stringify(sourceBody)],
    );
    let mode = "uncertain",
      calls = 0,
      paymentId = "",
      version = 0;
    const service = new PaymentService(pool, async (target, env, hooks) => {
      calls++;
      assert.equal(target.documentId, sourceId);
      assert.equal(target.body.notes, sourceBody.notes);
      assert.equal(target.bank.recipientName, correction.recipientName);
      assert.equal(env.FLOW_ENVIRONMENT, "sandbox");
      if (calls === 2) assert.equal(target.recovery?.guard, "guard-test");
      if (mode === "failed")
        throw new BillBankSyncError("bill_not_awaiting", "บิลต้องรออนุมัติ");
      await hooks.beforeWrite({
        guard: "guard-test",
        originalRemarks: "original",
        expectedRemarks: "updated",
      });
      const detail = await service.detail(owner, paymentId);
      assert.equal(detail.capabilities.canEdit, false);
      assert.equal(detail.capabilities.canSubmit, false);
      await assert.rejects(
        service.update(owner, paymentId, { ...correction, version }),
        /FlowAccount/,
      );
      await assert.rejects(
        service.transition(admin, paymentId, "cancel", {
          version,
          reason: "cancel",
        }),
        /FlowAccount/,
      );
      if (mode === "uncertain")
        throw new BillBankSyncError("timeout", "Check bill", true);
      return { kind: "synced", flowNumber: "RI-TEST" };
    });
    const created = await service.create(
      owner,
      { ...original, sourceDocumentId: sourceId },
      randomUUID(),
    );
    paymentId = created.payment.id;
    const sent = await service.submit(
      owner,
      paymentId,
      { version: 1 },
      randomUUID(),
    );
    assert.equal(calls, 0);
    const returned = await service.transition(admin, paymentId, "return", {
      version: sent.payment.version,
      reason: "fix",
    });
    const edited = await service.update(owner, paymentId, {
      ...correction,
      version: returned.payment.version,
    });
    version = edited.payment.version;
    const key = randomUUID();
    await assert.rejects(
      service.transition(owner, paymentId, "submit", { version }, randomUUID()),
      /FlowAccount/,
    );
    await assert.rejects(
      service.submit({ ...owner, id: "other" }, paymentId, { version }, key),
      /ไม่พบ/,
    );
    await assert.rejects(
      service.submit(owner, paymentId, { version: version - 1 }, key),
      /เปลี่ยนแล้ว/,
    );
    assert.equal(calls, 0);
    await assert.rejects(
      service.submit(owner, paymentId, { version }, key),
      /Check bill/,
    );
    const uncertain = await service.detail(owner, paymentId);
    assert.equal(uncertain.payment.status, "returned");
    assert.equal(uncertain.flowBillBankSync?.state, "uncertain");
    assert.equal(uncertain.capabilities.canEdit, false);
    assert.equal(uncertain.capabilities.canSubmit, true);
    await assert.rejects(
      service.update(owner, paymentId, { ...correction, version }),
      /FlowAccount/,
    );
    await query(
      "UPDATE payment_requests SET source_snapshot=jsonb_set(jsonb_set(source_snapshot,'{flowBillBankSync,state}','\"sending\"'),'{flowBillBankSync,leaseUntil}','\"2000-01-01T00:00:00.000Z\"') WHERE id=$1",
      [paymentId],
    );
    const expired = await service.detail(owner, paymentId);
    assert.equal(expired.capabilities.canEdit, false);
    assert.equal(expired.capabilities.canSubmit, true);
    await assert.rejects(
      service.update(owner, paymentId, { ...correction, version }),
      /FlowAccount/,
    );
    mode = "success";
    const result = await service.submit(owner, paymentId, { version }, key);
    assert.equal(result.payment.status, "pending");
    const repeat = await service.submit(owner, paymentId, { version }, key);
    assert.deepEqual(repeat, result);
    assert.equal(calls, 2);
    const final = await service.detail(admin, paymentId);
    assert.equal(final.flowBillBankSync?.state, "synced");
    assert.equal(
      final.events.filter((e) => e.action === "flow-bank-note-synced").length,
      1,
    );
    const notification = (
      await query(
        "SELECT payload FROM payment_outbox WHERE payment_id=$1 AND payment_version=$2",
        [paymentId, result.payment.version],
      )
    ).rows[0].payload;
    assert.equal(notification.accountNumber, correction.accountNumber);
    assert.deepEqual(
      (
        await query("SELECT body FROM receiving_documents WHERE id=$1", [
          sourceId,
        ])
      ).rows[0].body,
      sourceBody,
    );
    const again = await service.transition(admin, paymentId, "return", {
      version: result.payment.version,
      reason: "again",
    });
    const changed = await service.update(owner, paymentId, {
      ...correction,
      bankName: "Changed after sync",
      version: again.payment.version,
    });
    version = changed.payment.version;
    assert.equal(
      (await service.detail(owner, paymentId)).flowBillBankSync?.state,
      "pending",
    );
    mode = "failed";
    await assert.rejects(
      service.submit(owner, paymentId, { version }, randomUUID()),
      /รออนุมัติ/,
    );
    const failed = await service.detail(owner, paymentId);
    assert.equal(failed.payment.status, "returned");
    assert.equal(failed.flowBillBankSync?.state, "failed");
    assert.equal(failed.capabilities.canEdit, true);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await memory.close();
  }
});
