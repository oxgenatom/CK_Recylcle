import { test, expect } from "@playwright/test";

test("missing payment details identify each field and prevent sending until corrected", async ({ page }) => {
  const csrf = await (await page.request.get("/api/auth/csrf")).json();
  const productionServer = process.env.CK_TEST_PRODUCTION_SERVER === "true";
  await page.request.post("/api/auth/callback/" + (productionServer ? "password" : "credentials"), { form: {
    csrfToken: csrf.csrfToken, callbackUrl: "/", json: "true",
    ...(productionServer ? { username: "e2e-password-admin", password: "Synthetic-E2E-Password-2026!" } : { user: "mock-user" }),
  } });
  // Show the production send controls while all writes stay in the isolated mock server.
  await page.route("**/api/me", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), mode: "live", catalogEnvironment: "production", submissionEnabled: true } });
  });
  let submissions = 0;
  page.on("request", request => { if (request.url().endsWith("/submit")) submissions++; });
  await page.goto("/");
  await page.getByRole("button", { name: "＋ สร้างใบรับสินค้า" }).click();
  await page.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption("101");
  await page.getByLabel("ชื่อบัญชีผู้รับ", { exact: false }).fill("บัญชีที่ไม่ควรติดไปผู้จำหน่ายอื่น");
  await page.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption("102");
  const section = page.getByRole("region", { name: "บัญชีสำหรับโอนเงิน" });
  await expect(section.getByRole("alert")).toContainText("ยังไม่ได้กรอกชื่อบัญชีผู้รับ");
  await expect(section.getByRole("alert")).toContainText("ยังไม่ได้กรอกธนาคาร");
  await expect(section.getByRole("alert")).toContainText("ยังไม่ได้กรอกเลขบัญชี");
  const send = page.getByRole("button", { name: "ส่งเข้า FlowAccount", exact: true });
  await page.getByRole("button", { name: /กระดาษรีไซเคิล ＋/ }).click();
  await expect(send).toBeDisabled();
  await section.screenshot({ path: `test-results/payment-readiness-missing-${test.info().project.name}.png` });
  await page.getByRole("button", { name: "แก้ไขข้อมูลสำหรับโอนเงิน" }).click();
  await expect(page.locator("#receipt-bank-accountName")).toBeFocused();
  await page.locator("#receipt-bank-accountName").fill("ผู้รับทดสอบ");
  await expect(section.getByRole("alert")).not.toContainText("ยังไม่ได้กรอกชื่อบัญชีผู้รับ");
  await page.locator("#receipt-bank-name").fill("ธนาคารทดสอบ");
  await page.locator("#receipt-bank-accountNumber").fill("123");
  await expect(section.getByRole("alert")).toContainText("เลขบัญชีต้องเป็นตัวเลข 6–20 หลัก");
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "เก็บร่าง", exact: true }).click();
  await expect(page.locator(".workspace-feedback").getByRole("status")).toContainText("บันทึกบนเซิร์ฟเวอร์แล้ว");
  const receipts = await (await page.request.get("/api/receipts")).json();
  const saved = receipts.find((d: any) => d.body.bank?.accountNumber === "123");
  expect(saved).toBeTruthy();
  expect(saved.status).toBe("draft");
  // A direct API call cannot bypass the disabled button.
  const rejected = await page.request.post(`/api/receipts/${saved.id}/submit`, { headers: { Origin: new URL(page.url()).origin }, data: { version: saved.version } });
  expect(rejected.status()).toBe(422);
  expect((await rejected.json()).error).toContain("เลขบัญชีต้องเป็นตัวเลข 6–20 หลัก");
  submissions = 0;
  await page.reload();
  await page.locator(".receipt").filter({ hasText: saved.body.reference }).first().click();
  await expect(page.locator("#receipt-bank-accountNumber")).toHaveValue("123");
  await page.locator("#receipt-bank-accountNumber").fill("0012345678");
  await expect(section.getByRole("alert")).toHaveCount(0);
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await section.screenshot({ path: `test-results/payment-readiness-${test.info().project.name}.png` });
  await send.click();
  await expect(page.getByRole("heading", { name: "รายการใบรับสินค้า", exact: true })).toBeVisible();
  expect(submissions).toBe(1);
  const final = await (await page.request.get(`/api/receipts/${saved.id}`)).json();
  expect(final.status).toBe("synced");
  expect(final.body.bank.accountNumber).toBe("0012345678");
});
