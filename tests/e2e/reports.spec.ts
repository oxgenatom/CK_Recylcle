import { test, expect } from "@playwright/test";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
test("daily report authenticates, validates dates, includes more than 100 documents and opens receipts", async ({ page, request }) => {
  expect((await request.get("/api/reports/daily?date=2026-10-20")).status()).toBe(401);
  const csrf = await (await page.request.get("/api/auth/csrf")).json();
  await page.request.post("/api/auth/callback/credentials", { form: { csrfToken: csrf.csrfToken, user: "mock-user", callbackUrl: origin, json: "true" } });
  expect((await page.request.get("/api/reports/daily?date=2026-02-30")).status()).toBe(400);
  const date = "2026-01-15";
  const initial = await (await page.request.get(`/api/reports/daily?date=${date}`)).json();
  for (let i = 0; i < 101; i++) {
    const response = await page.request.post("/api/receipts", { headers: { Origin: origin }, data: { supplierId: "101", buyer: "Report test", date, reference: "", notes: "", warehouse: "", po: "", vatMode: "none", discount: "0", items: [{ productId: "201", quantity: "1", price: "0.10" }] } });
    expect(response.ok()).toBeTruthy();
  }
  const report = await (await page.request.get(`/api/reports/daily?date=${date}`)).json();
  expect(report.count).toBe(initial.count + 101);
  expect(report.receipts).toHaveLength(report.count);
  expect(Number(report.total)).toBeCloseTo(Number(initial.total) + 10.1, 2);
  await page.goto("/");
  await page.getByRole("button", { name: "Report · รายงาน", exact: true }).click();
  await page.getByLabel("วันที่เอกสาร").fill(date);
  await expect(page.getByRole("heading", { name: `ใบรับสินค้า · ${date}` })).toBeVisible();
  await expect(page.getByText(`${report.count} ใบ`, { exact: true })).toBeVisible();
  await page.locator(".report-table button").first().click();
  await expect(page.getByRole("heading", { name: "รับสินค้าเข้าคลัง", exact: true })).toBeVisible();
});
