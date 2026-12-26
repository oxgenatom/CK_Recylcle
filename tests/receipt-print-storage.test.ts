import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
register("../scripts/server-cli-loader.mjs", import.meta.url);

test("company print settings persist, protect concurrent changes, isolate environments and retain existing references", async () => {
  const memory = await PGlite.create();
  for (const file of (await readdir("migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort())
    await memory.exec(await readFile("migrations/" + file, "utf8"));
  await memory.exec(
    "INSERT INTO companies VALUES('print-company','Print'),('other','Other'); INSERT INTO profiles(identity) VALUES('admin'),('editor'); INSERT INTO memberships(identity,company_id,role) VALUES('admin','print-company','admin'),('editor','print-company','editor')",
  );
  const socket = new PGLiteSocketServer({
    db: memory,
    host: "127.0.0.1",
    port: 54344,
    maxConnections: 1,
  });
  await socket.start();
  Object.assign(process.env, {
    DATABASE_URL: "postgres://postgres@127.0.0.1:54344/postgres",
    DATABASE_CA_BASE64: "",
    DATABASE_TLS_SERVERNAME: "",
    DB_POOL_MAX: "1",
    FLOW_MODE: "mock",
    FLOW_ENVIRONMENT: "sandbox",
    CK_DB_ENVIRONMENT: "staging",
  });
  const { db } = await import("../lib/db");
  const { getReceiptPrintSettings, saveReceiptPrintSettings } =
    await import("../lib/receipt-print-storage");
  const { save } = await import("../lib/receipts");
  const admin = {
    id: "admin",
    company: "print-company",
    role: "admin" as const,
  };
  const editor = { ...admin, id: "editor", role: "editor" as const };
  const raw = {
    supplierId: "101",
    buyer: "test",
    date: "2026-12-22",
    reference: "",
    notes: "",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    items: [{ productId: "201", quantity: "1", price: "8.50" }],
  };
  try {
    const initial = await getReceiptPrintSettings(admin);
    assert.equal(initial.version, 0);
    assert.equal(initial.settings.referencePrefix, "CK");
    assert.equal(initial.settings.dateFormat, "iso");
    assert.equal(initial.settings.showSupplierAddress, true);
    const old = await save(editor, raw);
    assert.equal(old.body.reference, "CK-20261222-01");
    assert.equal(old.body.customerPhone, "02-123-4567");
    const custom = {
      ...initial.settings,
      referenceLabel: "เลขที่ใบรับสินค้า",
      referencePrefix: "ME",
      headerText: "ที่อยู่\nเบอร์โทร",
      footerText: "ขอบคุณ",
      dateFormat: "thai-long" as const,
      showSupplierAddress: false,
    };
    await assert.rejects(
      saveReceiptPrintSettings(editor, custom, 0),
      /เฉพาะแอดมิน/,
    );
    const saved = await saveReceiptPrintSettings(admin, custom, 0);
    assert.equal(saved.version, 1);
    assert.deepEqual((await getReceiptPrintSettings(editor)).settings, custom);
    assert.equal(
      (await getReceiptPrintSettings({ ...admin, company: "other" })).version,
      0,
    );
    await assert.rejects(
      saveReceiptPrintSettings({ ...admin, company: "other" }, custom, 0),
      /ถูกยกเลิก/,
    );
    await assert.rejects(
      saveReceiptPrintSettings(admin, custom, 0),
      /มีผู้แก้ไข/,
    );
    const concurrent = await Promise.allSettled([
      saveReceiptPrintSettings(admin, custom, 1),
      saveReceiptPrintSettings(admin, custom, 1),
    ]);
    assert.equal(
      concurrent.filter((result) => result.status === "fulfilled").length,
      1,
    );
    const fresh = await save(editor, { ...raw, customerPhone: "" });
    assert.equal(fresh.body.reference, "ME-20261222-02");
    assert.equal(fresh.body.customerPhone, "");
    const updated = await save(
      editor,
      { ...raw, reference: "FORGED", customerPhone: "0899999999" },
      old.id,
      old.version,
    );
    assert.equal(updated.body.reference, old.body.reference);
    assert.equal(updated.body.customerPhone, "0899999999");
    const parallel = await Promise.all([save(editor, raw), save(editor, raw)]);
    assert.deepEqual(parallel.map((r) => r.body.reference).sort(), [
      "ME-20261222-03",
      "ME-20261222-04",
    ]);
    await db().query(
      "INSERT INTO memberships(identity,company_id,role) VALUES('editor','other','editor')",
    );
    assert.equal(
      (await save({ ...editor, company: "other" }, raw)).body.reference,
      "CK-20261222-01",
    );
    await saveReceiptPrintSettings(
      admin,
      { ...custom, referencePrefix: "CK" },
      2,
    );
    assert.equal(
      (await save(editor, raw)).body.reference,
      "CK-20261222-05",
      "switching prefixes does not reset the daily counter",
    );
    await db().query(
      "UPDATE receipt_print_settings SET settings=settings-'referencePrefix'-'dateFormat'-'showSupplierAddress' WHERE company_id=$1",
      [admin.company],
    );
    assert.equal(
      (await getReceiptPrintSettings(admin)).settings.referencePrefix,
      "CK",
      "legacy JSON settings receive the default without a migration",
    );
    assert.equal((await save(editor, raw)).body.reference, "CK-20261222-06");
    assert.equal(
      (await getReceiptPrintSettings(admin)).settings.showSupplierAddress,
      true,
    );
    assert.equal(
      (await getReceiptPrintSettings(admin)).settings.dateFormat,
      "iso",
    );
    process.env.FLOW_MODE = "live";
    assert.equal((await getReceiptPrintSettings(admin)).version, 0);
    process.env.FLOW_MODE = "mock";
    await db().query(
      "UPDATE memberships SET active=false WHERE identity='admin'",
    );
    await assert.rejects(
      saveReceiptPrintSettings(admin, custom, 3),
      /ถูกยกเลิก/,
    );
  } finally {
    await db().end();
    await socket.stop();
    await memory.close();
  }
});
