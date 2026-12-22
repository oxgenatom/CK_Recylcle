import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";

register("../scripts/server-cli-loader.mjs", import.meta.url);

test("real-schema LINE worker claims fenced leases, freezes retry bodies, isolates scope and suppresses disabled config", async () => {
  const memory = await PGlite.create();
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort()) {
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    }
    const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
    const pool = {
      async query(sql: string, values?: unknown[]) {
        const result = await memory.query(sql, values);
        return {
          ...result,
          rowCount: result.rows.length || result.affectedRows || 0,
        };
      },
    } as unknown as Pool;
    await memory.exec(
      "INSERT INTO companies(id,name) VALUES('line-db-main','Main'),('line-db-other','Other')",
    );
    const groupId = "C" + "1".repeat(32);
    for (const [company, mode, environment] of [
      ["line-db-main", "mock", "mock"],
      ["line-db-other", "mock", "mock"],
      ["line-db-main", "live", "production"],
    ]) {
      await memory.query(
        "INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id) VALUES($1,$2,$3,true,$4)",
        [company, mode, environment, groupId],
      );
    }
    const env = {
      APP_COMPANY_ID: "line-db-main",
      FLOW_MODE: "mock",
      APP_BASE_URL: "https://payments.example.com",
      LINE_CHANNEL_ACCESS_TOKEN: "synthetic-only",
      LINE_CHANNEL_SECRET: "synthetic-only",
      PAYMENT_LINE_WORKER_ENABLED: "true",
    };
    let clock = new Date(Date.now() + 10000);
    async function seed(
      company = "line-db-main",
      mode = "mock",
      environment = "mock",
      expiredLease = false,
    ) {
      const paymentId = randomUUID(),
        outboxId = randomUUID(),
        retryKey = randomUUID();
      await memory.query(
        "INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,status,version,created_by) VALUES($1,$2,$3,$4,$5,'ผู้รับทดสอบ','ธนาคารทดสอบ','0123456789',3034.70,'synthetic worker integration','pending',2,'fixture')",
        [paymentId, company, mode, environment, "PAY-" + paymentId],
      );
      const snapshot = {
        paymentNo: "PAY-" + paymentId,
        recipientName: "ผู้รับทดสอบ",
        bankName: "ธนาคารทดสอบ",
        accountNumber: "0123456789",
        amount: "3034.70",
      };
      await memory.query(
        "INSERT INTO payment_outbox(id,payment_id,company_id,mode,environment,payment_version,event_type,destination,config_version,payload,retry_key,state,attempts,next_attempt_at,first_attempt_at,lease_until,lease_token) VALUES($1,$2,$3,$4,$5,2,'submitted',$6,1,$7,$8,$9,$10,$11,$12,$13,$14)",
        [
          outboxId,
          paymentId,
          company,
          mode,
          environment,
          groupId,
          JSON.stringify(snapshot),
          retryKey,
          expiredLease ? "sending" : "queued",
          expiredLease ? 1 : 0,
          new Date(clock.getTime() - 1000),
          expiredLease ? new Date(clock.getTime() - 60000) : null,
          expiredLease ? new Date(clock.getTime() - 1000) : null,
          expiredLease ? randomUUID() : null,
        ],
      );
      return { paymentId, outboxId, retryKey };
    }
    async function row(id: string) {
      return (
        await memory.query<Record<string, any>>(
          "SELECT * FROM payment_outbox WHERE id=$1",
          [id],
        )
      ).rows[0];
    }
    const main = await seed(),
      otherCompany = await seed("line-db-other"),
      otherEnvironment = await seed("line-db-main", "live", "production");
    const requests: { body: string; retryKey: string | null }[] = [];
    let status = 200;
    const fetcher = (async (_url: unknown, init: RequestInit) => {
      requests.push({
        body: String(init.body),
        retryKey: new Headers(init.headers).get("X-Line-Retry-Key"),
      });
      return new Response(null, { status });
    }) as typeof fetch;
    const first = await runPaymentLineBatch(pool, {
      env,
      fetcher,
      now: () => clock,
      limit: 1,
    });
    assert.equal(first.processed, 1);
    const accepted = await row(main.outboxId);
    assert.equal(accepted.state, "accepted");
    assert.equal(accepted.lease_token, null);
    assert.equal(accepted.lease_until, null);
    assert.ok(accepted.accepted_at);
    const message = JSON.parse(requests[0].body);
    assert.equal(message.to, groupId);
    assert.equal(requests[0].retryKey, main.retryKey);
    assert.equal(
      JSON.stringify(message.messages[0].contents.body).includes("0123456789"),
      false,
    );
    assert.equal(
      message.messages[0].contents.footer.contents[0].action.type,
      "clipboard",
    );
    assert.equal(
      message.messages[0].contents.footer.contents[0].action.clipboardText,
      "0123456789",
    );
    assert.equal(requests[0].body.includes("••••6789"), true);
    assert.equal(
      requests[0].body.includes(
        "/payments/" + main.paymentId + "?action=confirm",
      ),
      true,
    );
    assert.deepEqual(accepted.payload._lineMessage, message.messages[0]);
    assert.equal((await row(otherCompany.outboxId)).state, "queued");
    assert.equal((await row(otherEnvironment.outboxId)).state, "queued");

    const retried = await seed("line-db-main", "mock", "mock", true);
    status = 429;
    await runPaymentLineBatch(pool, {
      env,
      fetcher,
      now: () => clock,
      limit: 1,
    });
    const waiting = await row(retried.outboxId);
    assert.equal(waiting.state, "retry");
    assert.equal(waiting.attempts, 2);
    assert.equal(waiting.lease_token, null);
    assert.equal(
      new Date(waiting.next_attempt_at).getTime(),
      clock.getTime() + 60000,
    );
    clock = new Date(clock.getTime() + 61000);
    status = 200;
    await runPaymentLineBatch(pool, {
      env: { ...env, APP_BASE_URL: "https://changed.example.com" },
      fetcher,
      now: () => clock,
      limit: 1,
    });
    assert.equal((await row(retried.outboxId)).state, "accepted");
    assert.equal(requests[1].retryKey, retried.retryKey);
    assert.equal(requests[2].retryKey, retried.retryKey);
    assert.equal(
      requests[1].body,
      requests[2].body,
      "retry must preserve the frozen URI/body after origin changes",
    );

    const suppressed = await seed();
    await memory.query(
      "UPDATE payment_line_settings SET enabled=false WHERE company_id='line-db-main' AND mode='mock' AND environment='mock'",
    );
    const requestCount = requests.length;
    await runPaymentLineBatch(pool, {
      env,
      fetcher,
      now: () => clock,
      limit: 1,
    });
    assert.equal((await row(suppressed.outboxId)).state, "suppressed");
    assert.equal(requests.length, requestCount);
    assert.equal((await row(otherCompany.outboxId)).state, "queued");
    assert.equal((await row(otherEnvironment.outboxId)).state, "queued");
  } finally {
    await memory.close();
  }
});
