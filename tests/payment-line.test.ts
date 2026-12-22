import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { register } from "node:module";
import type { Pool } from "pg";
import {
  buildPaymentLineMessage,
  lineReadiness,
  pushPaymentLine,
  verifyLineSignature,
  retryDelayMs,
} from "../lib/payments/line";

test("LINE readiness defaults disabled and rejects unsafe application origins", () => {
  assert.equal(lineReadiness({}).workerConfigured, false);
  assert.equal(
    lineReadiness({ APP_BASE_URL: "http://localhost:3000" }).origin,
    null,
  );
  assert.equal(
    lineReadiness({ APP_BASE_URL: "https://user:secret@example.com" }).origin,
    null,
  );
  assert.equal(
    lineReadiness({ APP_BASE_URL: "https://example.com/path" }).origin,
    null,
  );
  const ready = lineReadiness({
    APP_BASE_URL: "https://example.com",
    LINE_CHANNEL_ACCESS_TOKEN: "fake",
    LINE_CHANNEL_SECRET: "fake",
    PAYMENT_LINE_WORKER_ENABLED: "true",
  });
  assert.equal(ready.missingEnv.length, 0);
  assert.equal(ready.webhookUrl, "https://example.com/api/line/webhook");
});

test("durable worker freezes body, uses lease fencing and retries with injected clock without network", async () => {
  register("../scripts/server-cli-loader.mjs", import.meta.url);
  const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
  const clock = new Date("2026-12-03T07:00:00Z");
  const statements: { sql: string; values: unknown[] }[] = [];
  let claimed = false;
  const job = {
    id: "job",
    payment_id: "11111111-1111-4111-8111-111111111111",
    company_id: "test",
    mode: "mock",
    environment: "mock",
    event_type: "submitted",
    payment_version: 2,
    destination: "fake-group",
    attempts: 1,
    first_attempt_at: clock,
    retry_key: "stable-test-key",
    payload: {
      paymentNo: "PAY-1",
      recipientName: "Example",
      bankName: "Test",
      accountNumber: "0123456789",
      amount: "10.20",
    },
  };
  const pool = {
    async query(sql: string, values: unknown[] = []) {
      statements.push({ sql, values });
      if (sql.includes("SELECT config_version FROM payment_line_settings"))
        return { rows: [{ config_version: 1 }], rowCount: 1 };
      if (sql.includes("FROM payment_line_credentials"))
        return { rows: [], rowCount: 0 };
      if (sql.includes("WITH candidate")) {
        if (claimed) return { rows: [], rowCount: 0 };
        claimed = true;
        return { rows: [job], rowCount: 1 };
      }
      if (sql.includes("SELECT status,version"))
        return { rows: [{ status: "pending", version: 2 }], rowCount: 1 };
      return { rows: [{ id: "job" }], rowCount: 1 };
    },
  } as unknown as Pool;
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    return new Response(null, { status: 429 });
  }) as typeof fetch;
  const result = await runPaymentLineBatch(pool, {
    env: {
      APP_COMPANY_ID: "test",
      FLOW_MODE: "mock",
      APP_BASE_URL: "https://example.com",
      LINE_CHANNEL_ACCESS_TOKEN: "fake",
      LINE_CHANNEL_SECRET: "fake",
      PAYMENT_LINE_WORKER_ENABLED: "true",
    },
    fetcher,
    now: () => clock,
    limit: 1,
  });
  assert.equal(result.processed, 1);
  assert.equal(calls, 1);
  assert.equal(
    statements.some(
      (s) => s.sql.includes("jsonb_set") && s.sql.includes("lease_token=$3"),
    ),
    true,
  );
  const final = statements.find((s) => s.sql.includes("accepted_at=CASE"));
  assert.equal(final?.values[0], "retry");
  assert.equal((final?.values[2] as Date).getTime(), clock.getTime() + 30000);
  assert.equal(final?.sql.includes("AND lease_token=$6"), true);
  const claim = statements.find((s) => s.sql.includes("WITH candidate"));
  assert.deepEqual(claim?.values.slice(2), ["test", "mock", "mock", 1]);
  assert.equal(
    claim?.sql.includes("o.company_id=$3 AND o.mode=$4 AND o.environment=$5"),
    true,
  );
});
test("LINE signature verifies exact raw body before deserialization", () => {
  const body = '{"events": [],"text":"ไทย"}',
    key = "unit-test-secret";
  const signature = createHmac("sha256", key).update(body).digest("base64");
  assert.equal(verifyLineSignature(body, signature, key), true);
  assert.equal(verifyLineSignature(body + " ", signature, key), false);
  assert.equal(verifyLineSignature(body, null, key), false);
  assert.equal(verifyLineSignature(body, signature, "wrong"), false);
});
test("Flex masks displayed accounts, copies the full account and keeps confirmation authenticated", () => {
  const message = buildPaymentLineMessage(
    "11111111-1111-4111-8111-111111111111",
    {
      paymentNo: "PAY-1",
      recipientName: "ทดสอบ",
      bankName: "ตัวอย่าง",
      accountNumber: "0123456789",
      amount: "3034.70",
    },
    "submitted",
    "https://example.com",
  );
  const body = JSON.stringify(message);
  assert.equal(
    JSON.stringify(message.contents.body).includes("0123456789"),
    false,
  );
  assert.equal(message.contents.footer.contents[0].action.type, "clipboard");
  assert.equal(
    message.contents.footer.contents[0].action.label,
    "คัดลอกเลขบัญชี",
  );
  assert.equal(
    message.contents.footer.contents[0].action.clipboardText,
    "0123456789",
  );
  assert.equal(body.includes("••••6789"), true);
  assert.equal(body.includes("?action=confirm"), true);
  assert.equal(body.includes('"type":"postback"'), false);
});
test("copy account is only offered for pending payments with a complete numeric account", () => {
  for (const [event, accountNumber] of [
    ["paid", "0123456789"],
    ["submitted", ""],
    ["submitted", "••••6789"],
  ]) {
    const message = buildPaymentLineMessage(
      "11111111-1111-4111-8111-111111111111",
      {
        paymentNo: "PAY-1",
        recipientName: "Example",
        bankName: "Test",
        accountNumber,
        amount: "10.20",
      },
      event,
      "https://example.com",
    );
    assert.equal(
      message.contents.footer.contents.some(
        (button) => button.action.type === "clipboard",
      ),
      false,
    );
    assert.equal(
      message.contents.footer.contents[0].action.uri,
      "https://example.com/payments/11111111-1111-4111-8111-111111111111",
    );
  }
});

test("LINE transport uses stable retry key and distinguishes accepted from retry/failure", async () => {
  const calls: RequestInit[] = [];
  const fetcher = (async (_url: unknown, init: RequestInit) => {
    calls.push(init);
    return new Response(null, { status: 503 });
  }) as typeof fetch;
  for (let i = 0; i < 2; i++)
    assert.equal(
      (
        await pushPaymentLine(
          "fake-group",
          {},
          "same-uuid",
          "fake-token",
          fetcher,
        )
      ).kind,
      "retry",
    );
  assert.equal(
    new Headers(calls[0].headers).get("X-Line-Retry-Key"),
    new Headers(calls[1].headers).get("X-Line-Retry-Key"),
  );
  assert.equal(calls[0].body, calls[1].body);
  assert.equal(calls[0].redirect, "error");
  const duplicate = (async () =>
    new Response(null, {
      status: 409,
      headers: { "x-line-accepted-request-id": "fake-accepted" },
    })) as typeof fetch;
  assert.equal(
    (await pushPaymentLine("fake", {}, "same", "fake", duplicate)).kind,
    "accepted",
  );
  const bad = (async () => new Response(null, { status: 400 })) as typeof fetch;
  assert.equal(
    (await pushPaymentLine("fake", {}, "same", "fake", bad)).kind,
    "failed",
  );
  assert.equal(retryDelayMs(2) > retryDelayMs(1), true);
});

test("worker never touches DB or transport while OA runtime is missing", async () => {
  register("../scripts/server-cli-loader.mjs", import.meta.url);
  const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
  const pool = {
    query() {
      throw new Error("must not touch database");
    },
  } as unknown as Pool;
  const result = await runPaymentLineBatch(pool, { env: {} });
  assert.deepEqual(result, { processed: 0, disabled: true });
});

test("worker suppresses old submitted event after payment already paid", async () => {
  register("../scripts/server-cli-loader.mjs", import.meta.url);
  const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
  const writes: unknown[][] = [];
  const pool = {
    async query(sql: string, values: unknown[] = []) {
      if (sql.includes("FROM payment_line_credentials"))
        return { rows: [], rowCount: 0 };
      writes.push(values);
      if (sql.includes("SELECT config_version FROM payment_line_settings"))
        return { rows: [{ config_version: 1 }], rowCount: 1 };
      if (sql.includes("WITH candidate"))
        return {
          rows: [
            {
              id: "job",
              payment_id: "id",
              company_id: "test",
              mode: "mock",
              environment: "mock",
              event_type: "submitted",
              payment_version: 2,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("SELECT status,version"))
        return { rows: [{ status: "paid", version: 3 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  } as unknown as Pool;
  const fetcher = (async () => {
    throw new Error("stale event must not send");
  }) as typeof fetch;
  await runPaymentLineBatch(pool, {
    env: {
      APP_COMPANY_ID: "test",
      APP_BASE_URL: "https://example.com",
      LINE_CHANNEL_ACCESS_TOKEN: "fake",
      LINE_CHANNEL_SECRET: "fake",
      PAYMENT_LINE_WORKER_ENABLED: "true",
    },
    fetcher,
    limit: 1,
  });
  assert.equal(
    writes.some((v) => v[0] === "suppressed" && v[1] === "stale_payment_event"),
    true,
  );
});
