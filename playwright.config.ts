import { defineConfig } from "@playwright/test";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
export default defineConfig({
  testDir: "tests/e2e",
  // These suites require the dedicated company, encryption and mail fixtures.
  // CI runs each through its matching config rather than the generic mock app.
  testIgnore: [
    "**/tenancy.spec.ts",
    "**/flowaccount-settings.spec.ts",
    "**/receipt-tenancy.spec.ts",
    "**/password-recovery.spec.ts",
    "**/system-mail-settings.spec.ts",
  ],
  workers: 1,
  timeout: 60000,
  use: { baseURL: origin, ...(process.env.CK_BROWSER_CHANNEL === "msedge" ? { channel: "msedge" } : {}) },
  webServer: {
    command: "npm run dev:mock",
    env: { CK_E2E: "true" },
    url: origin,
    reuseExistingServer: false,
  },
  projects: [
    { name: "mobile", use: { viewport: { width: 390, height: 844 } } },
    { name: "tablet", use: { viewport: { width: 1024, height: 768 } } },
  ],
});
