import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import type { Actor } from "../lib/model";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("encrypted LINE settings preserve blanks, isolate AAD/scope, fail closed, and rotate atomically without sending", async () => {
  const memory = await PGlite.create();
  const { loadLineEnvironment, getLineCredentialStatus, saveLineCredentials } =
    await import("../lib/payments/line-settings");
  const queryable = {
    query: (sql: string, values?: unknown[]) => memory.query<Record<string,any>>(sql, values),
  };
  const pool = {
    connect: async () => ({ ...queryable, release: () => {} }),
  } as unknown as Pool;
  const env = {
    FLOW_MODE: "mock",
    LINE_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 21).toString("base64"),
    LINE_CHANNEL_ACCESS_TOKEN: "environment-token",
    LINE_CHANNEL_SECRET: "environment-secret",
    APP_BASE_URL: "https://fallback.example.com",
  };
  const admin: Actor = {
    id: "line-admin",
    company: "line-test",
    role: "admin",
  };
  const editor: Actor = {
    id: "line-editor",
    company: "line-test",
    role: "editor",
  };
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec(
      "INSERT INTO companies VALUES('line-test','Test'),('line-other','Other'); INSERT INTO profiles(identity) VALUES('line-admin'),('line-editor'); INSERT INTO memberships(identity,company_id,role) VALUES('line-admin','line-test','admin'),('line-editor','line-test','editor'); INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id,config_version) VALUES('line-test','mock','mock',true,'Cold-group',7); INSERT INTO payment_line_groups(company_id,mode,environment,group_id) VALUES('line-test','mock','mock','Cold-group'); INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by) VALUES('11111111-1111-4111-8111-111111111101','line-test','mock','mock','PAY-1','Test','Bank','0123456789',1,'Test','line-editor'); INSERT INTO payment_outbox(id,payment_id,company_id,mode,environment,payment_version,event_type,retry_key,state,payload) VALUES('11111111-1111-4111-8111-111111111102','11111111-1111-4111-8111-111111111101','line-test','mock','mock',1,'submitted','11111111-1111-4111-8111-111111111103','queued','{}');",
    );
    assert.deepEqual(
      await loadLineEnvironment(queryable, admin.company, {
        ...env,
        LINE_SETTINGS_ENCRYPTION_KEY: undefined,
      }),
      { ...env, LINE_SETTINGS_ENCRYPTION_KEY: undefined },
    );
    await assert.rejects(
      saveLineCredentials(
        pool,
        editor,
        { accessToken: "forbidden-token" },
        env,
      ),
      /เฉพาะแอดมิน/,
    );
    await assert.rejects(
      saveLineCredentials(
        pool,
        { ...editor, role: "admin" },
        { accessToken: "forged-admin-token" },
        env,
      ),
      /เฉพาะแอดมิน/,
    );
    await assert.rejects(
      saveLineCredentials(
        pool,
        admin,
        { accessToken: "fake" },
        { ...env, LINE_SETTINGS_ENCRYPTION_KEY: undefined },
      ),
      /ต้องตั้ง/,
    );
    await assert.rejects(
      saveLineCredentials(pool, admin, { accessToken: "bad\ninside" }, env),
    );
    await assert.rejects(
      saveLineCredentials(pool, admin, { accessToken: "x".repeat(4097) }, env),
    );
    await assert.rejects(
      saveLineCredentials(pool, admin, { channelSecret: "x".repeat(257) }, env),
    );
    for (const url of [
      "http://example.com",
      "https://example.com/path",
      "https://example.com/?query=1",
      "https://example.com/#fragment",
      "https://user:password@example.com",
    ])
      await assert.rejects(
        saveLineCredentials(pool, admin, { appBaseUrl: url }, env),
        /HTTPS origin/,
      );
    const saved = await saveLineCredentials(
      pool,
      admin,
      {
        accessToken: "  stored-test-token  ",
        channelSecret: "stored-test-secret",
        appBaseUrl: "https://payments.example.com/",
      },
      env,
    );
    assert.deepEqual(saved, {
      saved: true,
      channelChanged: true,
      settingsDisabled: true,
    });
    let record = (
      await memory.query<Record<string, any>>(
        "SELECT * FROM payment_line_credentials",
      )
    ).rows[0];
    assert.match(record.access_token_ciphertext, /^v1\./);
    assert.match(record.channel_secret_ciphertext, /^v1\./);
    assert.equal(JSON.stringify(record).includes("stored-test-token"), false);
    assert.equal(JSON.stringify(record).includes("stored-test-secret"), false);
    const cipherBefore = record.access_token_ciphertext,
      secretBefore = record.channel_secret_ciphertext;
    let resolved = await loadLineEnvironment(queryable, admin.company, env);
    assert.equal(resolved.LINE_CHANNEL_ACCESS_TOKEN, "stored-test-token");
    assert.equal(resolved.LINE_CHANNEL_SECRET, "stored-test-secret");
    assert.equal(resolved.APP_BASE_URL, "https://payments.example.com");
    const settings = (
      await memory.query<Record<string, any>>(
        "SELECT * FROM payment_line_settings",
      )
    ).rows[0];
    assert.equal(settings.enabled, false);
    assert.equal(settings.approved_group_id, null);
    assert.equal(settings.config_version, 8);
    assert.equal(
      (await memory.query("SELECT * FROM payment_line_groups")).rows.length,
      0,
    );
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox",
        )
      ).rows[0].state,
      "suppressed",
    );
    const status = await getLineCredentialStatus(queryable, admin.company, env);
    assert.deepEqual(status, {
      encryptionKeyConfigured: true,
      storedAccessTokenConfigured: true,
      storedChannelSecretConfigured: true,
      storedAppBaseUrlConfigured: true,
    });
    assert.equal(
      Object.values(status).every((v) => typeof v === "boolean"),
      true,
    );
    const missingKey = { ...env, LINE_SETTINGS_ENCRYPTION_KEY: undefined };
    assert.equal(
      (await getLineCredentialStatus(queryable, admin.company, missingKey))
        .encryptionKeyConfigured,
      false,
    );
    await assert.rejects(
      loadLineEnvironment(queryable, admin.company, missingKey),
      /เข้ารหัสไว้/,
    );
    await assert.rejects(
      loadLineEnvironment(queryable, admin.company, {
        ...env,
        LINE_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 22).toString("base64"),
      }),
      /ไม่สามารถอ่าน/,
    );
    await assert.rejects(
      loadLineEnvironment(queryable, admin.company, {
        ...env,
        LINE_SETTINGS_ENCRYPTION_KEY: "invalid",
      }),
      /32 ไบต์/,
    );
    assert.equal(
      (await loadLineEnvironment(queryable, "line-other", env))
        .LINE_CHANNEL_ACCESS_TOKEN,
      "environment-token",
    );
    assert.equal(
      (
        await loadLineEnvironment(queryable, admin.company, {
          ...env,
          FLOW_MODE: "live",
          FLOW_ENVIRONMENT: "sandbox",
        })
      ).LINE_CHANNEL_ACCESS_TOKEN,
      "environment-token",
    );
    // An encrypted row transplanted to another company, mode or credential field cannot be opened.
    await memory.query(
      "INSERT INTO payment_line_credentials(company_id,mode,environment,access_token_ciphertext,updated_by) VALUES('line-other','mock','mock',$1,'line-admin')",
      [cipherBefore],
    );
    await assert.rejects(
      loadLineEnvironment(queryable, "line-other", env),
      /ไม่สามารถอ่าน/,
    );
    await memory.query(
      "INSERT INTO payment_line_credentials(company_id,mode,environment,access_token_ciphertext,updated_by) VALUES('line-test','live','sandbox',$1,'line-admin')",
      [cipherBefore],
    );
    await assert.rejects(
      loadLineEnvironment(queryable, admin.company, {
        ...env,
        FLOW_MODE: "live",
        FLOW_ENVIRONMENT: "sandbox",
      }),
      /ไม่สามารถอ่าน/,
    );
    await memory.query(
      "UPDATE payment_line_credentials SET channel_secret_ciphertext=$1 WHERE company_id='line-test' AND mode='mock'",
      [cipherBefore],
    );
    await assert.rejects(
      loadLineEnvironment(queryable, admin.company, env),
      /ไม่สามารถอ่าน/,
    );
    await memory.query(
      "UPDATE payment_line_credentials SET channel_secret_ciphertext=$1 WHERE company_id='line-test' AND mode='mock'",
      [secretBefore],
    );
    await saveLineCredentials(
      pool,
      admin,
      { accessToken: " \n ", channelSecret: "", appBaseUrl: "" },
      env,
    );
    record = (
      await memory.query<Record<string, any>>(
        "SELECT * FROM payment_line_credentials WHERE company_id='line-test' AND mode='mock'",
      )
    ).rows[0];
    assert.equal(record.access_token_ciphertext, cipherBefore);
    assert.equal(record.channel_secret_ciphertext, secretBefore);
    assert.equal(record.app_base_url, null);
    resolved = await loadLineEnvironment(queryable, admin.company, env);
    assert.equal(resolved.APP_BASE_URL, "https://fallback.example.com");
    // Saving an equal token uses a fresh random nonce, but does not clear a still-valid group candidate.
    await memory.exec(
      "INSERT INTO payment_line_groups(company_id,mode,environment,group_id) VALUES('line-test','mock','mock','Ccurrent-group')",
    );
    assert.equal(
      (
        await saveLineCredentials(
          pool,
          admin,
          { accessToken: "stored-test-token" },
          env,
        )
      ).channelChanged,
      false,
    );
    record = (
      await memory.query<Record<string, any>>(
        "SELECT * FROM payment_line_credentials WHERE company_id='line-test' AND mode='mock'",
      )
    ).rows[0];
    assert.notEqual(record.access_token_ciphertext, cipherBefore);
    assert.equal(
      (await memory.query("SELECT * FROM payment_line_groups")).rows.length,
      1,
    );
    // Failure after credential write must roll back credentials, settings and queue changes together.
    await memory.exec(
      "UPDATE payment_line_settings SET enabled=true,approved_group_id='Ccurrent-group' WHERE company_id='line-test'; UPDATE payment_outbox SET state='queued'; CREATE FUNCTION fail_line_settings() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated_line_settings_failure'; END $$; CREATE TRIGGER line_settings_failure BEFORE UPDATE ON payment_line_settings FOR EACH ROW EXECUTE FUNCTION fail_line_settings();",
    );
    await assert.rejects(
      saveLineCredentials(
        pool,
        admin,
        {
          accessToken: "rotation-that-must-rollback",
          channelSecret: "rotation-secret",
        },
        env,
      ),
      /simulated_line_settings_failure/,
    );
    resolved = await loadLineEnvironment(queryable, admin.company, env);
    assert.equal(resolved.LINE_CHANNEL_ACCESS_TOKEN, "stored-test-token");
    assert.equal(resolved.LINE_CHANNEL_SECRET, "stored-test-secret");
    assert.equal(
      (
        await memory.query<{ state: string }>(
          "SELECT state FROM payment_outbox",
        )
      ).rows[0].state,
      "queued",
    );
    assert.equal(
      (await memory.query("SELECT * FROM payment_line_groups")).rows.length,
      1,
    );
    await memory.exec(
      "DROP TRIGGER line_settings_failure ON payment_line_settings; DROP FUNCTION fail_line_settings();",
    );
    await memory.exec(
      "UPDATE memberships SET active=false WHERE identity='line-admin'",
    );
    await assert.rejects(
      saveLineCredentials(
        pool,
        admin,
        { accessToken: "revoked-admin-token" },
        env,
      ),
      /เฉพาะแอดมิน/,
    );
  } finally {
    await memory.close();
  }
});
