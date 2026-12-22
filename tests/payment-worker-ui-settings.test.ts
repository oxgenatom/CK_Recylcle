import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import type { Actor } from "../lib/model";

register("../scripts/server-cli-loader.mjs", import.meta.url);

test("worker resolves encrypted UI credentials and origin, obeys worker flag, and never falls back on a wrong key", async () => {
  const memory = await PGlite.create();
  const { saveLineCredentials } = await import("../lib/payments/line-settings");
  const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
  let databaseCalls = 0;
  const queryable = {
    async query(sql: string, values?: unknown[]) {
      databaseCalls++;
      const result = await memory.query<Record<string, any>>(sql, values);
      return {
        ...result,
        rowCount: result.rows.length || result.affectedRows || 0,
      };
    },
  };
  const pool = {
    ...queryable,
    connect: async () => ({ ...queryable, release() {} }),
  } as unknown as Pool;
  const env = {
    APP_COMPANY_ID: "line-ui-worker",
    FLOW_MODE: "mock",
    PAYMENT_LINE_WORKER_ENABLED: "true",
    LINE_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 39).toString("base64"),
  };
  const admin: Actor = {
    company: "line-ui-worker",
    id: "line-ui-admin",
    role: "admin",
  };
  const group = "C" + "3".repeat(32);
  const clock = new Date(Date.now() + 5000);
  const requests: { authorization: string | null; body: string }[] = [];
  const fetcher = (async (_url: unknown, init: RequestInit) => {
    requests.push({
      authorization: new Headers(init.headers).get("Authorization"),
      body: String(init.body),
    });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec(
      "INSERT INTO companies(id,name) VALUES('line-ui-worker','Worker UI Test'); INSERT INTO profiles(identity) VALUES('line-ui-admin'); INSERT INTO memberships(identity,company_id,role) VALUES('line-ui-admin','line-ui-worker','admin')",
    );
    await saveLineCredentials(
      pool,
      admin,
      {
        accessToken: "synthetic-db-access-token",
        channelSecret: "synthetic-db-channel-secret",
        appBaseUrl: "https://ui-configured.example.com",
      },
      env,
    );
    await memory.query(
      "INSERT INTO payment_line_groups(company_id,mode,environment,group_id) VALUES($1,'mock','mock',$2)",
      [admin.company, group],
    );
    await memory.query(
      "UPDATE payment_line_settings SET enabled=true,approved_group_id=$2 WHERE company_id=$1 AND mode='mock' AND environment='mock'",
      [admin.company, group],
    );
    const version = (
      await memory.query<{ config_version: number }>(
        "SELECT config_version FROM payment_line_settings WHERE company_id=$1",
        [admin.company],
      )
    ).rows[0].config_version;
    async function seed(configVersion = version) {
      const paymentId = randomUUID(),
        jobId = randomUUID();
      await memory.query(
        "INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,status,version,created_by) VALUES($1,$2,'mock','mock',$3,'ทดสอบ','ทดสอบ','0123456789',10.20,'UI credential integration','pending',2,$4)",
        [paymentId, admin.company, "PAY-" + paymentId, admin.id],
      );
      await memory.query(
        "INSERT INTO payment_outbox(id,payment_id,company_id,mode,environment,payment_version,event_type,retry_key,payload,destination,config_version,next_attempt_at) VALUES($1,$2,$3,'mock','mock',2,'submitted',$4,$5,$6,$7,$8)",
        [
          jobId,
          paymentId,
          admin.company,
          randomUUID(),
          JSON.stringify({
            paymentNo: "PAY-" + paymentId,
            recipientName: "ทดสอบ",
            bankName: "ทดสอบ",
            accountNumber: "0123456789",
            amount: "10.20",
          }),
          group,
          configVersion,
          new Date(clock.getTime() - 1000),
        ],
      );
      return jobId;
    }
    const firstJob = await seed();
    const beforeDisabled = databaseCalls;
    assert.deepEqual(
      await runPaymentLineBatch(pool, {
        env: { ...env, PAYMENT_LINE_WORKER_ENABLED: "false" },
        fetcher,
        now: () => clock,
        limit: 1,
      }),
      { processed: 0, disabled: true },
    );
    assert.equal(
      databaseCalls,
      beforeDisabled,
      "disabled worker must not resolve secrets or mutate queues",
    );
    assert.equal(requests.length, 0);
    assert.deepEqual(
      await runPaymentLineBatch(pool, {
        env,
        fetcher,
        now: () => clock,
        limit: 1,
      }),
      { processed: 1, disabled: false },
    );
    assert.equal(requests[0].authorization, "Bearer synthetic-db-access-token");
    assert.equal(
      requests[0].body.includes("https://ui-configured.example.com/payments/"),
      true,
    );
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox WHERE id=$1",
          [firstJob],
        )
      ).rows[0].state,
      "accepted",
    );
    const row = (
      await memory.query(
        "SELECT access_token_ciphertext,channel_secret_ciphertext FROM payment_line_credentials",
      )
    ).rows[0];
    assert.equal(
      JSON.stringify(row).includes("synthetic-db-access-token"),
      false,
    );
    assert.equal(
      JSON.stringify(row).includes("synthetic-db-channel-secret"),
      false,
    );

    const secondJob = await seed();
    await assert.rejects(
      runPaymentLineBatch(pool, {
        env: {
          ...env,
          LINE_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 40).toString("base64"),
          LINE_CHANNEL_ACCESS_TOKEN: "old-environment-token-must-not-send",
          LINE_CHANNEL_SECRET: "old-environment-secret",
          APP_BASE_URL: "https://old-environment.example.com",
        },
        fetcher,
        now: () => clock,
        limit: 1,
      }),
      /ไม่สามารถอ่าน/,
    );
    assert.equal(
      requests.length,
      1,
      "decryption failure must never fall back to environment credentials or send",
    );
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox WHERE id=$1",
          [secondJob],
        )
      ).rows[0].state,
      "queued",
    );

    // Rotate/re-enable while the first fake HTTP request is in flight. A batch using old plaintext
    // must not claim new-version work; the next batch must resolve and use the new credentials.
    let newVersionJob: string | null = null;
    let rotated = false;
    const rotatingFetcher = (async (_url: unknown, init: RequestInit) => {
      requests.push({
        authorization: new Headers(init.headers).get("Authorization"),
        body: String(init.body),
      });
      if (!rotated) {
        rotated = true;
        await saveLineCredentials(
          pool,
          admin,
          {
            accessToken: "rotated-db-access-token",
            channelSecret: "rotated-db-channel-secret",
            appBaseUrl: "https://rotated-ui.example.com",
          },
          env,
        );
        await memory.query(
          "INSERT INTO payment_line_groups(company_id,mode,environment,group_id) VALUES($1,'mock','mock',$2)",
          [admin.company, group],
        );
        await memory.query(
          "UPDATE payment_line_settings SET enabled=true,approved_group_id=$2 WHERE company_id=$1 AND mode='mock' AND environment='mock'",
          [admin.company, group],
        );
        const newVersion = (
          await memory.query<{ config_version: number }>(
            "SELECT config_version FROM payment_line_settings WHERE company_id=$1",
            [admin.company],
          )
        ).rows[0].config_version;
        newVersionJob = await seed(newVersion);
      }
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    await runPaymentLineBatch(pool, {
      env,
      fetcher: rotatingFetcher,
      now: () => clock,
      limit: 10,
    });
    assert.equal(
      requests.length,
      2,
      "old-credential batch must stop before claiming new config-version work",
    );
    assert.equal(requests[1].authorization, "Bearer synthetic-db-access-token");
    assert.ok(newVersionJob);
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox WHERE id=$1",
          [newVersionJob],
        )
      ).rows[0].state,
      "queued",
    );
    await runPaymentLineBatch(pool, {
      env,
      fetcher,
      now: () => clock,
      limit: 1,
    });
    assert.equal(requests.length, 3);
    assert.equal(requests[2].authorization, "Bearer rotated-db-access-token");
    assert.equal(
      requests[2].body.includes("https://rotated-ui.example.com/payments/"),
      true,
    );
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox WHERE id=$1",
          [newVersionJob],
        )
      ).rows[0].state,
      "accepted",
    );
  } finally {
    await memory.close();
  }
});
