import nextEnv from "@next/env";
import {
  sandboxConfig,
  catalogConfig,
  SANDBOX_BASE,
} from "../lib/flowaccount/config";
// Local development/testing only. Never use this database or login on Vercel.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mockProducts, mockSuppliers } from "../lib/flowaccount/core";
import { calculate } from "../lib/money";
import { hashPassword } from "../lib/passwords";
const sandbox = process.argv.includes("--sandbox");
const port = process.env.CK_PORT || "3000";
if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
  throw new Error("invalid_local_port");
const catalog = process.argv.includes("--catalog");
const production = process.argv.includes("--production");
if (production && !catalog) throw new Error("production_requires_catalog_mode");
if (catalog) {
  nextEnv.loadEnvConfig(process.cwd(), true);
  catalogConfig({
    ...process.env,
    FLOW_ENVIRONMENT: production ? "production" : "sandbox",
    FLOW_PRODUCTION_READ_APPROVED: production ? "true" : "false",
  });
}
if (sandbox) {
  nextEnv.loadEnvConfig(process.cwd(), true);
  sandboxConfig({ ...process.env, FLOW_API_APPROVED: "true" });
}
await mkdir(".local", { recursive: true });
const test = process.env.CK_E2E === "true" || process.env.CK_RECOVERY_E2E === "true";
if (test && (sandbox || catalog)) throw new Error("E2E must use mock");
const d = await PGlite.create(
  test
    ? "memory://"
    : catalog
      ? `.local/catalog-${production ? "production" : "sandbox"}-db`
      : sandbox
        ? ".local/sandbox-db"
        : ".local/mock-db",
);
await d.exec(
  "CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY)",
);
for (const file of (await readdir("migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  if (
    !(await d.query("SELECT name FROM schema_migrations WHERE name=$1", [file]))
      .rows.length
  ) {
    await d.exec(await readFile("migrations/" + file, "utf8"));
    await d.query("INSERT INTO schema_migrations VALUES($1)", [file]);
  }
}
await d.exec(
  "INSERT INTO companies(id,name) VALUES('mock-company','CK Mock'),('other-company','Other Mock') ON CONFLICT DO NOTHING; INSERT INTO profiles(identity) VALUES('mock-user'),('mock-editor'),('mock-disabled') ON CONFLICT DO NOTHING; INSERT INTO memberships(identity,company_id,role,active) VALUES('mock-user','mock-company','admin',true),('mock-editor','mock-company','editor',true),('mock-disabled','mock-company','sender',false) ON CONFLICT DO NOTHING;",
);
if (sandbox)
  await d.exec(
    "INSERT INTO companies(id,name) VALUES('sandbox-company','CK Sandbox') ON CONFLICT DO NOTHING;INSERT INTO profiles(identity) VALUES('sandbox-user') ON CONFLICT DO NOTHING;INSERT INTO memberships(identity,company_id,role) VALUES('sandbox-user','sandbox-company','admin') ON CONFLICT DO NOTHING;",
  );
if (catalog)
  await d.exec(
    "INSERT INTO companies(id,name) VALUES('catalog-company','CK Local Catalog') ON CONFLICT DO NOTHING; INSERT INTO profiles(identity) VALUES('catalog-user') ON CONFLICT DO NOTHING; INSERT INTO memberships(identity,company_id,role) VALUES('catalog-user','catalog-company','editor') ON CONFLICT DO NOTHING;",
  );
if (test) {
  // Synthetic password fixtures exist only in the ephemeral CK_E2E mock DB.
  // They are never created by normal local, catalog, sandbox or hosted starts.
  for (const fixture of [
    { identity: "password|test-admin", username: "e2e-password-admin", name: "แอดมินทดสอบรหัสผ่าน", role: "admin", mustChange: false },
    { identity: "password|test-editor", username: "e2e-password-editor", name: "พนักงานทดสอบรหัสผ่าน", role: "editor", mustChange: true },
    { identity: "password|line-settings-admin", username: "e2e-line-admin", name: "แอดมินตั้งค่า LINE ทดสอบ", role: "admin", mustChange: false },
    { identity: "password|line-settings-editor", username: "e2e-line-editor", name: "พนักงานตั้งค่า LINE ทดสอบ", role: "editor", mustChange: false },
  ]) {
    await d.query("INSERT INTO profiles(identity,display_name) VALUES($1,$2)", [fixture.identity, fixture.name]);
    await d.query("INSERT INTO memberships(identity,company_id,role,active) VALUES($1,'mock-company',$2,true)", [fixture.identity, fixture.role]);
    await d.query("INSERT INTO password_accounts(identity,company_id,username,display_name,password_hash,must_change) VALUES($1,'mock-company',$2,$3,$4,$5)", [fixture.identity, fixture.username, fixture.name, await hashPassword("Synthetic-E2E-Password-2026!"), fixture.mustChange]);
  }
  await d.exec("INSERT INTO profiles(identity) VALUES('mock-approver'),('mock-reviewer'),('mock-sender'); INSERT INTO memberships(identity,company_id,role,can_review,can_approve) VALUES('mock-approver','mock-company','editor',true,true),('mock-reviewer','mock-company','editor',true,false),('mock-sender','mock-company','sender',false,false)");
  for (const [dayIndex, date] of ["2026-03-19", "2026-03-20"].entries()) for (const [index, state] of ["active", "cancelled", "deleted"].entries()) {
    const id = `dddddddd-dddd-4ddd-8ddd-ddddddddddd${dayIndex * 3 + index}`;
    const body = { supplierId: mockSuppliers[0].id, supplier: mockSuppliers[0], buyer: "ทิพสุคนธ์ สิงคะกุล", date, reference: `STATUS-${state}-${date}`, notes: "E2E fixture only", warehouse: "", po: "", vatMode: "none" as const, discount: "0", catalogEnvironment: "mock", items: [{ productId: mockProducts[0].id, product: mockProducts[0], quantity: "1", price: "8.50" }] };
    const totals = calculate(body);
    await d.query("INSERT INTO receiving_documents(id,company_id,body,totals,subtotal,vat,total,mode,created_by,updated_by,status,flow_id,flow_number,flow_document_status) VALUES($1,'mock-company',$2,$3,8.5,0,8.5,'mock','mock-user','mock-user','synced',$4,$5,$6)", [id, JSON.stringify(body), JSON.stringify(totals), `mock-status-${state}-${date}`, `STATUS-${state}-${date}`, state]);
  }
  // Keep the interrupted-submission fixture otherwise valid, so retry reaches
  // the unknown-status guard instead of failing payment-detail validation.
  const raw = {
    supplierId: mockSuppliers[0].id,
    buyer: "stale test",
    date: "2026-10-08",
    reference: "stale",
    notes: "",
    warehouse: "",
    po: "",
    vatMode: "none" as const,
    discount: "0",
    supplier: mockSuppliers[0],
    catalogEnvironment: "mock",
    bank: { name: "ธนาคารทดสอบ", accountName: "บัญชีทดสอบค้างส่ง", accountNumber: "0012345678", branch: "" },
    items: [{ productId: mockProducts[0].id, product: mockProducts[0], quantity: "1", price: "8.50" }],
  };
  const rawTotals = calculate(raw);
  for (const [id, company, status] of [
    ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "other-company", "draft"],
    ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "mock-company", "submitting"],
  ])
    await d.query(
      "INSERT INTO receiving_documents(id,company_id,body,totals,subtotal,vat,total,mode,created_by,updated_by,status,updated_at) VALUES($1,$2,$3,$5,$6,$7,$8,'mock','mock-user','mock-user',$4,now()-interval '5 minutes')",
      [id, company, JSON.stringify(raw), status, JSON.stringify(rawTotals), rawTotals.subtotal, rawTotals.vat, rawTotals.total],
    );
  await d.exec(
    "INSERT INTO submission_attempts(id,document_id,status,request_hash) VALUES('cccccccc-cccc-4ccc-8ccc-cccccccccccc','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','submitting','test')",
  );
}
const server = new PGLiteSocketServer({
  db: d,
  host: "127.0.0.1",
  port: Number(process.env.CK_TEST_DB_PORT||54329),
  maxConnections: 1,
});
await server.start();
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    process.env.CK_TEST_PRODUCTION_SERVER === "true" ? "start" : "dev",
    "--hostname",
    "127.0.0.1",
    "--port",
    port,
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: `postgres://postgres@127.0.0.1:${process.env.CK_TEST_DB_PORT||54329}/postgres`,
      DATABASE_CA_BASE64: "",
      DATABASE_TLS_SERVERNAME: "",
      DB_POOL_MAX: "1",
      APP_COMPANY_ID: catalog
        ? "catalog-company"
        : sandbox
          ? "sandbox-company"
          : "mock-company",
      NEXTAUTH_URL: "http://127.0.0.1:" + port,
      NEXTAUTH_SECRET: randomBytes(32).toString("hex"),
      ...(test ? { LINE_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString("base64") } : {}),
      MOCK_LOGIN_ENABLED: sandbox || catalog ? "false" : "true",
      LOCAL_CATALOG_LOGIN_ENABLED: catalog ? "true" : "false",
      FLOW_ENVIRONMENT: production ? "production" : "sandbox",
      FLOW_PRODUCTION_READ_APPROVED: production ? "true" : "false",
      LOCAL_SANDBOX_LOGIN_ENABLED: sandbox ? "true" : "false",
      FLOW_BASE_URL: catalog ? process.env.FLOW_BASE_URL : SANDBOX_BASE,
      FLOW_MODE: sandbox || catalog ? "live" : "mock",
      FLOW_API_APPROVED: sandbox || catalog ? "true" : "false",
    },
  },
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  child.kill();
  await server.stop();
  await d.close();
  process.exit();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", async (code) => {
  if (stopping) return;
  await server.stop();
  await d.close();
  process.exit(code || 0);
});
