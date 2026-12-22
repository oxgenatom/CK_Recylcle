import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { buildPaymentLineMessage } from "../lib/payments/line";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("LINE pending and paid cards include the receipt reference and Flow serial without fabricating standalone references", () => {
  const snapshot = {
    paymentNo: "PAY-1",
    recipientName: "Example",
    bankName: "Test",
    accountNumber: "0123456789",
    amount: "10.10",
    sourceReference: "120701",
    sourceFlowNumber: "RI2026120126",
  };
  for (const event of ["submitted", "paid"]) {
    const card = buildPaymentLineMessage(
      "11111111-1111-4111-8111-111111111111",
      snapshot,
      event,
      "https://example.com",
    );
    assert.match(JSON.stringify(card), /อ้างอิงบิลรับซื้อ: 120701/);
    assert.match(JSON.stringify(card), /เอกสาร FlowAccount: RI2026120126/);
  }
  const { sourceReference, sourceFlowNumber, ...standalone } = snapshot;
  assert.ok(
    !JSON.stringify(
      buildPaymentLineMessage(
        "11111111-1111-4111-8111-111111111111",
        standalone,
        "submitted",
        "https://example.com",
      ),
    ).includes("อ้างอิงบิลรับซื้อ"),
  );
});

test("only the selected confirmed slip is queued once, scoped, sent and shown as uploaded; unknown outcomes never auto-upload twice", async () => {
  const memory = await PGlite.create(),
    oldMode = process.env.FLOW_MODE;
  process.env.FLOW_MODE = "mock";
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec(
      "INSERT INTO companies VALUES('slip-test','Test'),('slip-other','Other');INSERT INTO profiles(identity)VALUES('admin');INSERT INTO memberships(identity,company_id,role)VALUES('admin','slip-test','admin');INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id)VALUES('slip-test','mock','mock',true,'test-group')",
    );
    const query = async (sql: string, values?: unknown[]) => {
      const r = await memory.query<Record<string, any>>(sql, values);
      return { ...r, rowCount: r.rows.length || r.affectedRows || 0 };
    };
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as Pool;
    const { PaymentService } = await import("../lib/payments/service"),
      service = new PaymentService(pool),
      actor = { id: "admin", company: "slip-test", role: "admin" as const };
    const { runFlowSlipBatch } =
      await import("../lib/payments/flow-slip-worker");
    let sequence = 0;
    async function confirmed() {
      const documentId = randomUUID(),
        flowId = String(1200 + ++sequence),
        flowNumber = "RI-" + flowId;
      await query(
        "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_id,flow_number)VALUES($1,'slip-test','synced',1,$2,'{}',10.10,0,10.10,'mock','admin','admin',$3,$4)",
        [
          documentId,
          JSON.stringify({
            reference: "120701",
            date: "2026-12-07",
            catalogEnvironment: "mock",
            supplierId: "101",
            bank: {
              name: "Test",
              accountName: "Example",
              accountNumber: "0123456789",
            },
          }),
          flowId,
          flowNumber,
        ],
      );
      const p = await service.create(
        actor,
        {
          sourceDocumentId: documentId,
          recipientName: "Example",
          bankName: "Test",
          accountNumber: "0123456789",
          amount: "10.10",
          description: "ชำระบิล 120701",
        },
        "create-" + documentId,
      );
      await service.transition(
        actor,
        p.payment.id,
        "submit",
        { version: 1 },
        "submit-" + documentId,
      );
      const unused = await service.upload(
        actor,
        p.payment.id,
        "slip",
        "unused.pdf",
        Buffer.from("%PDF-1.7\nunused"),
      );
      const chosen = await service.upload(
        actor,
        p.payment.id,
        "slip",
        "wrong-extension.png",
        Buffer.from("%PDF-1.7\nselected"),
      );
      assert.equal(
        (
          await query(
            "SELECT * FROM payment_slip_sync_jobs WHERE payment_id=$1",
            [p.payment.id],
          )
        ).rowCount,
        0,
      );
      const confirmation = {
        version: 2,
        slipAttachmentId: chosen.attachment.id,
        paidAt: new Date().toISOString(),
        acknowledged: true,
      };
      await service.transition(
        actor,
        p.payment.id,
        "confirm-paid",
        confirmation,
        "confirm-" + documentId,
      );
      await service.transition(
        actor,
        p.payment.id,
        "confirm-paid",
        confirmation,
        "confirm-" + documentId,
      );
      const job = (
        await query(
          "SELECT * FROM payment_slip_sync_jobs WHERE payment_id=$1",
          [p.payment.id],
        )
      ).rows[0];
      assert.equal(job.attachment_id, chosen.attachment.id);
      assert.notEqual(job.attachment_id, unused.attachment.id);
      assert.match(job.filename, /\.pdf$/);
      assert.equal(job.state, "queued");
      return { id: p.payment.id, documentId };
    }
    const env = {
      APP_COMPANY_ID: "slip-test",
      FLOW_MODE: "mock",
      FLOW_PAYMENT_SLIP_UPLOAD_ENABLED: "true",
    };
    let now = new Date(Date.now() + 10000),
      uploads = 0;
    const main = await confirmed();
    const notifications = (
      await query("SELECT payload FROM payment_outbox WHERE payment_id=$1", [
        main.id,
      ])
    ).rows;
    assert.ok(
      notifications.every(
        (r) =>
          r.payload.sourceReference === "120701" &&
          r.payload.sourceFlowNumber.startsWith("RI-"),
      ),
    );
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async (target) => {
        assert.equal(target.bytes.toString(), "%PDF-1.7\nselected");
        assert.equal(target.documentId, main.documentId);
        return async () => {
          uploads++;
          return { kind: "uploaded", code: "uploaded", attachmentId: "777" };
        };
      },
    });
    assert.equal(
      (await service.detail(actor, main.id)).flowSlipSync.state,
      "uploaded",
    );
    assert.equal(
      (
        await query(
          "SELECT upstream_attachment_id FROM payment_slip_sync_jobs WHERE payment_id=$1",
          [main.id],
        )
      ).rows[0].upstream_attachment_id,
      "777",
    );
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => {
        throw Error("must not repeat");
      },
    });
    assert.equal(uploads, 1);
    const uncertain = await confirmed();
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => async () => {
        uploads++;
        return {
          kind: "uncertain",
          code: "flow_attachment_network_or_timeout",
        };
      },
    });
    assert.equal(
      (await service.detail(actor, uncertain.id)).flowSlipSync.state,
      "uncertain",
    );
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => {
        throw Error("must not repeat");
      },
    });
    assert.equal(uploads, 2);
    const interrupted = await confirmed();
    await query(
      "UPDATE payment_slip_sync_jobs SET state='sending',lease_until=now()-interval '1 second' WHERE payment_id=$1",
      [interrupted.id],
    );
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => {
        throw Error("must not repeat");
      },
    });
    assert.equal(
      (await service.detail(actor, interrupted.id)).flowSlipSync.state,
      "uncertain",
    );
    const retry = await confirmed();
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => {
        throw Error("temporary auth failure");
      },
    });
    assert.equal(
      (await service.detail(actor, retry.id)).flowSlipSync.state,
      "retry",
    );
    now = new Date(now.getTime() + 61000);
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => async () => ({
        kind: "uploaded",
        code: "uploaded",
        attachmentId: "888",
      }),
    });
    assert.equal(
      (await service.detail(actor, retry.id)).flowSlipSync.state,
      "uploaded",
    );
    const changed = await confirmed();
    await runFlowSlipBatch(pool, {
      env,
      now: () => now,
      prepare: async () => {
        await query(
          "UPDATE receiving_documents SET flow_document_status='cancelled' WHERE id=$1",
          [changed.documentId],
        );
        return async () => {
          throw Error("cancelled document must not upload");
        };
      },
    });
    assert.equal(
      (await service.detail(actor, changed.id)).flowSlipSync.state,
      "blocked",
    );
    const scoped = await confirmed();
    await query(
      "UPDATE payment_slip_sync_jobs SET environment='sandbox' WHERE payment_id=$1",
      [scoped.id],
    );
    assert.equal(
      (
        await runFlowSlipBatch(pool, {
          env,
          now: () => now,
          prepare: async () => {
            throw Error("wrong scope");
          },
        })
      ).processed,
      0,
    );
  } finally {
    if (oldMode === undefined) delete process.env.FLOW_MODE;
    else process.env.FLOW_MODE = oldMode;
    await memory.close();
  }
});

test("FlowAccount transport verifies the exact source and posts one typed base64 file; auth/rate limits differ from uncertain POST results", async () => {
  const { prepareFlowSlip, SlipTargetMismatch } =
    await import("../lib/flowaccount/payment-slip");
  const target = {
    documentId: "11111111-1111-4111-8111-111111111111",
    flowId: "1234",
    flowNumber: "RI1234",
    amount: "10.10",
    supplierId: "101",
    date: "2026-12-07",
    filename: "CK-PAY-1-slip-abc.pdf",
    mime: "application/pdf",
    bytes: Buffer.from("%PDF-1.7\nsynthetic"),
  };
  const env = {
    FLOW_MODE: "live",
    FLOW_ENVIRONMENT: "sandbox",
    FLOW_BASE_URL: "https://openapi.flowaccount.com/test",
    FLOW_API_APPROVED: "true",
    FLOW_CLIENT_ID: "synthetic",
    FLOW_CLIENT_SECRET: "synthetic",
    FLOW_PAYMENT_SLIP_UPLOAD_ENABLED: "true",
  };
  for (const status of [200, 401, 429, 500]) {
    let posts = 0,
      budget = 0;
    const upload = await prepareFlowSlip(target, env, {
      beforeRequest: async () => {
        budget++;
      },
      fetcher: (async (url, init) => {
        if (String(url).endsWith("/token"))
          return Response.json({
            access_token: "synthetic",
            expires_in: 3600,
            token_type: "Bearer",
          });
        if (String(url).endsWith("/purchases/1234"))
          return Response.json({
            status: true,
            data: {
              documentId: 1234,
              documentSerial: "RI1234",
              externalDocumentId: "ck-11111111111141118111111111111111",
              contactId: 101,
              publishedOn: "2026-12-07",
              grandTotal: 10.1,
              statusString: "approved",
            },
          });
        assert.equal(
          String(url),
          "https://openapi.flowaccount.com/test/purchases/1234/attachment/base64",
        );
        assert.equal(init?.method, "POST");
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body, {
          files: [
            {
              fileName: target.filename,
              base64Data: target.bytes.toString("base64"),
            },
          ],
        });
        posts++;
        return Response.json(
          {
            status: true,
            data: [{ attachmentId: 77, attachmentName: target.filename }],
          },
          { status },
        );
      }) as typeof fetch,
    });
    const result = await upload();
    assert.equal(
      result.kind,
      status === 200 ? "uploaded" : status === 500 ? "uncertain" : "retry",
    );
    assert.equal(posts, 1);
    assert.equal(budget, 3);
  }
  let posts = 0;
  await assert.rejects(
    () =>
      prepareFlowSlip(target, env, {
        beforeRequest: async () => {},
        fetcher: (async (url) => {
          if (String(url).endsWith("/token"))
            return Response.json({
              access_token: "synthetic",
              expires_in: 3600,
              token_type: "Bearer",
            });
          if (String(url).includes("/attachment")) posts++;
          return Response.json({
            status: true,
            data: {
              documentId: 1234,
              documentSerial: "WRONG",
              externalDocumentId: "foreign",
            },
          });
        }) as typeof fetch,
      }),
    SlipTargetMismatch,
  );
  assert.equal(posts, 0);
});
