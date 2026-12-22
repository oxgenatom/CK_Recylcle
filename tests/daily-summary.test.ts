import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import {
  buildDailyPaymentSummary,
  bangkokReportClock,
} from "../lib/payments/daily-summary";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("daily text uses exact totals, CK statuses, complete accounts and bounded ordered messages", () => {
  const rows = [
    {
      reference: "120701",
      recipientName: "ตัวอย่าง",
      bankName: "ตัวอย่าง",
      accountNumber: "0123456789",
      amount: "1940.10",
      paid: false,
    },
    {
      reference: "120702",
      recipientName: "ตัวอย่าง2",
      bankName: "เงินสด",
      accountNumber: "",
      amount: "0.20",
      paid: true,
    },
  ];
  const report = buildDailyPaymentSummary("2026-12-07", rows);
  assert.equal(report.total, "1940.30");
  assert.equal(report.paidTotal, "0.20");
  assert.equal(report.unpaidTotal, "1940.10");
  assert.match(report.messages[0].text, /วันที่ 7\/12\/69/);
  assert.match(report.messages[0].text, /1.❌120701/);
  assert.match(report.messages[0].text, /2.✅120702/);
  assert.match(report.messages[0].text, /0123456789 ยอดโอน 1,940.10 บาท/);
  assert.match(report.messages[0].text, /ยอดเงิน 0.20 บาท/);
  const long = buildDailyPaymentSummary(
    "2026-12-07",
    Array.from({ length: 250 }, (_, i) => ({
      ...rows[0],
      reference: String(i + 1),
      recipientName: "😀".repeat(90),
    })),
  );
  assert.ok(long.messages.length > 1);
  assert.ok(long.messages.every((m) => m.text.length <= 5000));
  assert.match(long.messages.at(-1)!.text, /250.❌250/);
  assert.equal(buildDailyPaymentSummary("2026-12-07", []).count, 0);
  assert.throws(() => buildDailyPaymentSummary("2026-02-30", rows));
  assert.deepEqual(bangkokReportClock(new Date("2026-12-08T17:00:00Z")), {
    date: "2026-12-09",
    time: "00:00",
  });
});

test("scoped daily report previews, queues once, retries immutable parts and schedules once at 18:00 Bangkok", async () => {
  const memory = await PGlite.create();
  try {
    for (const file of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + file, "utf8"));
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
    const { DailySummaryService } =
      await import("../lib/payments/summary-service");
    const { runDailySummaryBatch } =
      await import("../lib/payments/summary-worker");
    await memory.exec(
      "INSERT INTO companies VALUES('summary-test','Test'),('other-summary','Other'); INSERT INTO profiles(identity) VALUES('admin'),('editor'),('foreign'); INSERT INTO memberships(identity,company_id,role) VALUES('admin','summary-test','admin'),('editor','summary-test','editor'),('foreign','other-summary','admin'); INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id,config_version) VALUES('summary-test','mock','mock',true,'fake-group',1)",
    );
    const env = {
      APP_COMPANY_ID: "summary-test",
      FLOW_MODE: "mock",
      APP_BASE_URL: "https://example.com",
      LINE_CHANNEL_ACCESS_TOKEN: "fake-token",
      LINE_CHANNEL_SECRET: "fake-secret",
      PAYMENT_LINE_WORKER_ENABLED: "true",
    };
    const admin = {
      id: "admin",
      company: "summary-test",
      role: "admin" as const,
    };
    const service = new DailySummaryService(pool, env),
      date = "2030-12-09";
    const receiptId = randomUUID();
    async function receipt(
      company: string,
      environment: string,
      status: string,
      amount: string,
      reference: string,
      id = randomUUID(),
      flowStatus = "active",
    ) {
      await query(
        "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_document_status) VALUES($1,$2,$3,1,$4,'{}',$5,0,$5,'mock','admin','admin',$6)",
        [
          id,
          company,
          status,
          JSON.stringify({
            date,
            reference,
            catalogEnvironment: environment,
            bank: {
              name: "Test",
              accountName: "Example",
              accountNumber: "0123456789",
            },
            supplier: { name: "Supplier" },
          }),
          amount,
          flowStatus,
        ],
      );
    }
    await receipt(
      "summary-test",
      "mock",
      "synced",
      "100.10",
      "120901",
      receiptId,
    );
    await receipt("summary-test", "mock", "synced", "0.20", "120902");
    await receipt("summary-test", "mock", "draft", "999", "draft");
    await receipt(
      "summary-test",
      "mock",
      "synced",
      "999",
      "cancelled",
      randomUUID(),
      "cancelled",
    );
    await receipt("other-summary", "mock", "synced", "999", "foreign");
    await receipt("summary-test", "sandbox", "synced", "999", "sandbox");
    const paymentId = randomUUID(),
      attachmentId = randomUUID();
    await query(
      "INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,source_document_id,source_document_version,source_snapshot) VALUES($1,'summary-test','mock','mock','PAY-1','Example','Test','0123456789',100.10,'Test','admin',$2,1,'{}')",
      [paymentId, receiptId],
    );
    await query(
      "INSERT INTO payment_attachments(id,payment_id,company_id,type,original_name,mime,size,sha256,content,uploaded_by) VALUES($1,$2,'summary-test','slip','test.pdf','application/pdf',1,'synthetic',$3,'admin')",
      [attachmentId, paymentId, Buffer.from("x")],
    );
    await query(
      "UPDATE payment_requests SET status='paid',paid_by='admin',paid_at=now(),confirmed_at=now(),slip_attachment_id=$2 WHERE id=$1",
      [paymentId, attachmentId],
    );
    const report = await service.preview(admin, date);
    assert.equal(report.count, 2);
    assert.equal(report.total, "100.30");
    assert.equal(report.paidCount, 1);
    await assert.rejects(
      () => service.preview({ ...admin, id: "editor", role: "editor" }, date),
      /แอดมิน/,
    );
    await assert.rejects(
      () => service.preview({ ...admin, id: "foreign" }, date),
      /แอดมิน/,
    );
    await assert.rejects(
      () => service.send(admin, date, "a".repeat(64)),
      /เปลี่ยน/,
    );
    const queued = await service.send(admin, date, report.digest);
    assert.equal(queued.duplicate, false);
    assert.equal(
      (await service.send(admin, date, report.digest)).duplicate,
      true,
    );
    const calls: { body: string; key: string }[] = [];
    let rejectFirst = true;
    const fetcher = (async (_url: unknown, init: RequestInit) => {
      calls.push({
        body: String(init.body),
        key: new Headers(init.headers).get("X-Line-Retry-Key")!,
      });
      return new Response(null, { status: rejectFirst ? 503 : 200 });
    }) as typeof fetch;
    await query(
      "UPDATE payment_summary_outbox SET next_attempt_at='2030-12-09T10:58:00Z'",
    );
    let now = new Date("2030-12-09T10:59:00Z");
    assert.equal(
      (await runDailySummaryBatch(pool, { env, now: () => now, fetcher }))
        .processed,
      1,
    );
    rejectFirst = false;
    now = new Date(now.getTime() + 31000);
    await runDailySummaryBatch(pool, { env, now: () => now, fetcher });
    assert.deepEqual(calls[0], calls[1]);
    await service.saveSchedule(admin, true, "18:00");
    await query(
      "UPDATE payment_summary_settings SET updated_at='2030-12-08T00:00:00Z'",
    );
    await runDailySummaryBatch(pool, { env, now: () => now, fetcher });
    assert.equal(
      (
        await query(
          "SELECT count(*)::int n FROM payment_summary_runs WHERE kind='automatic'",
        )
      ).rows[0].n,
      0,
    );
    now = new Date("2030-12-09T11:00:00Z");
    await runDailySummaryBatch(pool, { env, now: () => now, fetcher });
    await runDailySummaryBatch(pool, { env, now: () => now, fetcher });
    assert.equal(
      (
        await query(
          "SELECT count(*)::int n FROM payment_summary_runs WHERE kind='automatic'",
        )
      ).rows[0].n,
      1,
    );
    assert.equal(calls.length, 3);
    // Enabling a new schedule after its cutoff starts tomorrow and never backfills older days.
    await query(
      "UPDATE payment_summary_settings SET updated_at='2030-12-10T11:01:00Z'",
    );
    now = new Date("2030-12-10T11:02:00Z");
    await runDailySummaryBatch(pool, { env, now: () => now, fetcher });
    assert.equal(calls.length, 3);
    // A previously paid request no longer labels an edited receipt as paid.
    await query("UPDATE receiving_documents SET version=2 WHERE id=$1", [
      receiptId,
    ]);
    assert.equal((await service.preview(admin, date)).paidCount, 0);
    const fresh = await service.preview(admin, date);
    await service.send(admin, date, fresh.digest);
    await query(
      "UPDATE payment_line_settings SET config_version=2,approved_group_id='new-group'",
    );
    await runDailySummaryBatch(pool, { env, now: () => now, fetcher });
    assert.equal(calls.length, 3);
    assert.ok(
      (
        await query(
          "SELECT id FROM payment_summary_outbox WHERE state='suppressed'",
        )
      ).rowCount,
    );
    assert.throws(() => service.saveSchedule(admin, true, "25:00"), /HH:mm/);
  } finally {
    await memory.close();
  }
});
