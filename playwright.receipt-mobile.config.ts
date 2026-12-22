import { defineConfig } from "@playwright/test";
import base from "./playwright.config";
export default defineConfig({
  ...base,
  testMatch: "receipt-mobile-save.spec.ts",
  outputDir: "test-results-webkit",
  use: {
    baseURL: "http://127.0.0.1:" + (process.env.CK_PORT || "3000"),
    browserName: "webkit",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  },
  projects: [{ name: "webkit-iphone" }],
});
