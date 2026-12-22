import { defineConfig } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const port = "3047";
mkdirSync(".local", { recursive: true });
const mailbox = path.resolve(".local/recovery-test-mailbox.jsonl");
writeFileSync(mailbox, "");
export default defineConfig({
  testDir: "tests/e2e", testMatch: ["password-recovery.spec.ts","system-mail-settings.spec.ts"], workers: 1, timeout: 90000,
  use: { baseURL: "http://127.0.0.1:" + port, actionTimeout: 15000, trace: "retain-on-failure", screenshot: "only-on-failure", ...(process.env.CK_BROWSER_CHANNEL === "msedge" ? { channel: "msedge" } : {}) },
  webServer: {
    command: "npm run dev:mock",
    env: { CK_E2E: "false", CK_TEST_PRODUCTION_SERVER: "true", CK_MULTI_TENANT_ENABLED: "true", CK_SELF_SIGNUP_ENABLED: "true", CK_SIGNUP_RATE_LIMIT: "100", CK_PORT: port, CK_TEST_DB_PORT: "54347", CK_RECOVERY_E2E: "true", CK_TEST_MAILBOX: mailbox, CK_RECOVERY_GMAIL_USER: "sender@example.test", CK_RECOVERY_GMAIL_APP_PASSWORD: "abcdefghijklmnop", CK_SYSTEM_MAIL_ADMIN_IDS: "password|test-admin", CK_INTEGRATION_ENCRYPTION_KEY: Buffer.alloc(32,7).toString("base64"), NODE_OPTIONS: '--require="' + path.resolve("scripts/recovery-mail-test-hook.cjs").replaceAll('\\', '/') + '"' },
    url: "http://127.0.0.1:" + port, reuseExistingServer: false, timeout: 120000,
  },
  projects: [{ name: "mobile", use: { viewport: { width: 390, height: 844 } } }, { name: "desktop", use: { viewport: { width: 1365, height: 900 } } }],
});
