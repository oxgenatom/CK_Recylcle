import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("confirmed Flow success durably creates one pending request and one LINE notification without backfilling or overriding manual decisions", async () => {
  const memory = await PGlite.create();
  const oldMode = process.env.FLOW_MODE;
  process.env.FLOW_MODE = "mock";
  try {
    const migration = "015_automatic_payment_creation.sql";
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql") && n !== migration)
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec(
      "INSERT INTO companies VALUES('auto-test','Test'),('auto-other','Other'); INSERT INTO profiles(identity) VALUES('owner'); INSERT INTO memberships(identity,company_id,role) VALUES('owner','auto-test','editor'); INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id) VALUES('auto-test','mock','mock',true,'fake-group')",
    );
    const query = async (sql: string, values?: unknown[]) => {
      const r = await memory.query<Record<string, any>>(sql, values);
      return { ...r, rowCount: r.rows.length || r.affectedRows || 0 };
    };
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as Pool;
    const bank = {
      name: "Test Bank",
      accountName: "Example",
      accountNumber: "0123456789",
    };
    async function seed(
      options: {
        company?: string;
        environment?: string;
        status?: string;
        missingBank?: boolean;
      } = {},
    ) {
      const id = randomUUID();
      await query(
        "INSERT INTO receiving_documents(id,company_id,status,version,body,totals,subtotal,vat,total,mode,created_by,updated_by,flow_id,flow_number) VALUES($1,$2,$3,1,$4,'{}',100.10,0,100.10,'mock','owner','owner',$5,$6)",
        [
          id,
          options.company || "auto-test",
          options.status || "draft",
          JSON.stringify({
            date: "2026-12-09",
            reference: id.slice(0, 8),
            catalogEnvironment: options.environment || "mock",
            bank: options.missingBank ? {} : bank,
            supplier: { name: "Example" },
          }),
          options.status === "synced" ? id : null,
          options.status === "synced" ? "RI-" + id : null,
        ],
      );
      return id;
    }
    const historical = await seed({ status: "synced" });
    await memory.exec(await readFile("migrations/" + migration, "utf8"));
    assert.equal(
      (await query("SELECT * FROM payment_creation_jobs")).rowCount,
      0,
    );
    const good = await seed(),
      unknown = await seed(),
      failed = await seed(),
      missing = await seed({ missingBank: true }),
      foreign = await seed({ company: "auto-other" }),
      sandbox = await seed({ environment: "sandbox" }),
      manual = await seed();
    const sync = async (id: string, status = "synced") =>
      query(
        "UPDATE receiving_documents SET status=$2,flow_id=$1::text,flow_number='RI-'||$1::text,version=version+1 WHERE id=$1",
        [id, status],
      );
    await sync(unknown, "unknown");
    await sync(failed, "failed");
    assert.equal(
      (await query("SELECT * FROM payment_creation_jobs")).rowCount,
      0,
    );
    for (const id of [good, unknown, missing, foreign, sandbox, manual])
      await sync(id);
    const { PaymentService } = await import("../lib/payments/service");
    const service = new PaymentService(pool),
      owner = { id: "owner", company: "auto-test", role: "editor" as const };
    const manualSource = await service.sourceDetail(owner, manual);
    const existing = await service.create(
      owner,
      {
        recipientName: manualSource.recipientName,
        bankName: manualSource.bankName,
        accountNumber: manualSource.accountNumber,
        amount: manualSource.amount,
        description: manualSource.description,
        sourceDocumentId: manual,
      },
      "manual-existing-request",
    );
    await service.transition(owner, existing.payment.id, "cancel", {
      version: 1,
      reason: "Owner cancelled",
    });
    const { runAutomaticPaymentCreation } =
      await import("../lib/payments/automatic-creation");
    const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
    const env = {
      APP_COMPANY_ID: "auto-test",
      FLOW_MODE: "mock",
      PAYMENT_LINE_WORKER_ENABLED: "true",
      APP_BASE_URL: "https://example.com",
      LINE_CHANNEL_ACCESS_TOKEN: "fake",
      LINE_CHANNEL_SECRET: "fake",
    };
    const first = await runAutomaticPaymentCreation(pool, { env });
    assert.equal(first.created, 2);
    assert.equal(first.blocked, 1);
    const payments = (
      await query(
        "SELECT * FROM payment_requests WHERE source_document_id=$1",
        [good],
      )
    ).rows;
    assert.equal(payments.length, 1);
    assert.equal(payments[0].status, "pending");
    assert.equal(payments[0].account_number, "0123456789");
    assert.equal(payments[0].amount, "100.10");
    assert.equal(payments[0].source_document_version, 2);
    assert.equal(
      (
        await query(
          "SELECT state FROM payment_creation_jobs WHERE document_id=$1",
          [missing],
        )
      ).rows[0].state,
      "blocked",
    );
    assert.equal(
      (
        await query(
          "SELECT state FROM payment_creation_jobs WHERE document_id=$1",
          [foreign],
        )
      ).rows[0].state,
      "queued",
    );
    assert.equal(
      (
        await query(
          "SELECT state FROM payment_creation_jobs WHERE document_id=$1",
          [sandbox],
        )
      ).rows[0].state,
      "queued",
    );
    assert.equal(
      (
        await query("SELECT status FROM payment_requests WHERE id=$1", [
          existing.payment.id,
        ])
      ).rows[0].status,
      "cancelled",
    );
    assert.equal(
      (
        await query(
          "SELECT * FROM payment_requests WHERE source_document_id=$1",
          [historical],
        )
      ).rowCount,
      0,
    );
    await query("UPDATE receiving_documents SET status='synced' WHERE id=$1", [
      good,
    ]);
    assert.equal((await runAutomaticPaymentCreation(pool, { env })).created, 0);
    assert.equal((await query("SELECT * FROM payment_outbox")).rowCount, 2);
    let pushes = 0;
    await runPaymentLineBatch(pool, {
      env,
      now: () => new Date(Date.now() + 10000),
      fetcher: (async (url, init) => {
        assert.equal(String(url), "https://api.line.me/v2/bot/message/push");
        const body = JSON.parse(String(init?.body));
        assert.equal(body.to, "fake-group");
        assert.match(JSON.stringify(body), /0123456789/);
        pushes++;
        return new Response(null, { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(pushes, 2);
    await runAutomaticPaymentCreation(pool, { env });
    assert.equal((await query("SELECT * FROM payment_outbox")).rowCount, 2);
    await assert.rejects(
      () =>
        service.create(
          owner,
          {
            recipientName: "Example",
            bankName: "Test Bank",
            accountNumber: "0123456789",
            amount: "100.10",
            description: "duplicate",
            sourceDocumentId: good,
          },
          "duplicate-source-key",
        ),
      /คำขอจ่าย/,
    );
    // Creating the request stays independent of the group's messaging switch.
    await query("UPDATE payment_line_settings SET enabled=false");
    const offline = await seed();
    await sync(offline);
    assert.equal(
      (
        await runAutomaticPaymentCreation(pool, {
          env: { ...env, PAYMENT_LINE_WORKER_ENABLED: "false" },
        })
      ).created,
      1,
    );
    assert.equal(
      (
        await query(
          "SELECT o.state FROM payment_outbox o JOIN payment_requests p ON p.id=o.payment_id WHERE p.source_document_id=$1",
          [offline],
        )
      ).rows[0].state,
      "disabled",
    );
  } finally {
    if (oldMode === undefined) delete process.env.FLOW_MODE;
    else process.env.FLOW_MODE = oldMode;
    await memory.close();
  }
});

test("a local outbox failure rolls back payment creation and retries safely while preserving confirmed Flow success", async () => {
  const memory = await PGlite.create();
  try {
    for (const name of (await readdir("migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await memory.exec(await readFile("migrations/" + name, "utf8"));
    await memory.exec("INSERT INTO companies VALUES('auto-rollback','Test')");
    const id = randomUUID();
    const rawQuery = async (sql: string, values?: unknown[]) => {
      const r = await memory.query<Record<string, any>>(sql, values);
      return { ...r, rowCount: r.rows.length || r.affectedRows || 0 };
    };
    await rawQuery(
      "INSERT INTO receiving_documents(id,company_id,body,totals,subtotal,vat,total,mode,created_by,updated_by) VALUES($1,'auto-rollback',$2,'{}',10,0,10,'mock','fixture','fixture')",
      [
        id,
        JSON.stringify({
          reference: "test",
          catalogEnvironment: "mock",
          bank: {
            name: "Test",
            accountName: "Example",
            accountNumber: "0123456789",
          },
        }),
      ],
    );
    await rawQuery(
      "UPDATE receiving_documents SET status='synced',flow_id='123',flow_number='RI123' WHERE id=$1",
      [id],
    );
    let fail = true;
    const query = async (sql: string, values?: unknown[]) => {
      if (fail && sql.startsWith("INSERT INTO payment_outbox"))
        throw Error("synthetic failure");
      return rawQuery(sql, values);
    };
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as Pool;
    const { runAutomaticPaymentCreation } =
      await import("../lib/payments/automatic-creation");
    const env = { APP_COMPANY_ID: "auto-rollback", FLOW_MODE: "mock" };
    await runAutomaticPaymentCreation(pool, { env });
    assert.equal(
      (await rawQuery("SELECT * FROM payment_requests")).rowCount,
      0,
    );
    assert.equal(
      (
        await rawQuery("SELECT status FROM receiving_documents WHERE id=$1", [
          id,
        ])
      ).rows[0].status,
      "synced",
    );
    assert.equal(
      (
        await rawQuery(
          "SELECT state FROM payment_creation_jobs WHERE document_id=$1",
          [id],
        )
      ).rows[0].state,
      "queued",
    );
    fail = false;
    await rawQuery("UPDATE payment_creation_jobs SET next_attempt_at=now()");
    assert.equal((await runAutomaticPaymentCreation(pool, { env })).created, 1);
    assert.equal(
      (await rawQuery("SELECT * FROM payment_requests")).rowCount,
      1,
    );
    assert.equal(
      (await rawQuery("SELECT last_number FROM payment_counters")).rows[0]
        .last_number,
      1,
    );
  } finally {
    await memory.close();
  }
});
