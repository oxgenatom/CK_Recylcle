import { test, expect } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles" });

test("receipt list keeps the first saved time in Thailand through edits and reloads", async ({ page }, info) => {
  const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
  const csrf = await (await page.request.get("/api/auth/csrf")).json();
  await page.request.post("/api/auth/callback/credentials", {
    form: { csrfToken: csrf.csrfToken, user: "mock-user", callbackUrl: origin, json: "true" },
  });
  const body = {
    supplierId: "101", buyer: "test", date: "2026-12-11",
    reference: "", notes: "", warehouse: "", po: "",
    vatMode: "none", discount: "0",
    items: [{ productId: "201", quantity: "30", price: "2.00" }],
  };
  const response = await page.request.post("/api/receipts", {
    headers: { Origin: origin }, data: body,
  });
  expect(response.ok()).toBeTruthy();
  const receipt = await response.json();
  expect(receipt.created_at).toBeTruthy();
  const createdAt = new Date(receipt.created_at);
  const expected = "บันทึก " + createdAt.toLocaleTimeString("en-GB", {
    timeZone: "Asia/Bangkok", hourCycle: "h23",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }) + " น.";
  await page.goto("/");
  const row = page.locator(".receipt-list-entry").filter({
    has: page.locator(".receipt-number", { hasText: receipt.body.reference }),
  });
  await expect(row.locator(".receipt-date > span")).toHaveText(body.date);
  const time = row.locator(".receipt-recorded-time");
  await expect(time).toHaveText(expected);
  await expect(time).toHaveAttribute("datetime", createdAt.toISOString());
  await expect(time).toHaveAttribute("title", /เวลาไทย/);
  await expect(row.locator(".draft-delete")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: info.outputPath("receipt-recorded-time.png"), fullPage: true });

  const updatedResponse = await page.request.put("/api/receipts/" + receipt.id, {
    headers: { Origin: origin },
    data: { draft: { ...body, notes: "แก้ไขภายหลัง" }, version: receipt.version },
  });
  expect(updatedResponse.ok()).toBeTruthy();
  const updated = await updatedResponse.json();
  expect(updated.created_at).toBe(receipt.created_at);
  expect(updated.updated_at).not.toBe(receipt.updated_at);
  await page.reload();
  await expect(time).toHaveText(expected);
  await expect(time).toHaveAttribute("datetime", createdAt.toISOString());

  await page.setViewportSize({ width: 1764, height: 900 });
  await expect(time).toBeVisible();
  expect(await time.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.screenshot({ path: info.outputPath("receipt-recorded-time-desktop.png"), fullPage: true });
});
