import { test, expect } from "@playwright/test";

test("POS selects products and saves the fixed ทิพสุคนธ์ สิงคะกุล buyer", async ({ page }) => {
  const csrf = await (await page.request.get("/api/auth/csrf")).json();
  await page.request.post("/api/auth/callback/credentials", {
    form: { csrfToken: csrf.csrfToken, user: "mock-user", callbackUrl: "/", json: "true" },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "＋ สร้างใบรับสินค้า" }).click();
  const buyer = page.getByLabel("ผู้ทำรายการ", { exact: true });
  await expect(buyer).toHaveValue("ทิพสุคนธ์ สิงคะกุล");
  await expect(buyer).toHaveAttribute("readonly", "");
  await page.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption("101");
  await page.getByRole("button", { name: /กระดาษรีไซเคิล ＋/ }).click();
  await expect(page.getByLabel("จำนวนรับ 1", { exact: true })).toHaveValue("1");
  await expect(page.getByRole("button", { name: "ลดจำนวนสินค้า 1", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "เพิ่มจำนวนสินค้า 1", exact: true }).click();
  await expect(page.getByLabel("จำนวนรับ 1", { exact: true })).toHaveValue("2");
  await page.getByRole("button", { name: "ลดจำนวนสินค้า 1", exact: true }).click();
  await expect(page.getByLabel("จำนวนรับ 1", { exact: true })).toHaveValue("1");
  await page.getByLabel("จำนวนรับ 1", { exact: true }).fill("1.25");
  await page.getByRole("button", { name: "เพิ่มจำนวนสินค้า 1", exact: true }).click();
  await expect(page.getByLabel("จำนวนรับ 1", { exact: true })).toHaveValue("2.25");
  await page.getByRole("button", { name: "ลดจำนวนสินค้า 1", exact: true }).click();
  await expect(page.getByLabel("จำนวนรับ 1", { exact: true })).toHaveValue("1.25");
  await page.getByLabel("จำนวนรับ 1", { exact: true }).fill("10");
  await page.getByRole("button", { name: "เก็บร่าง", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("บันทึกบนเซิร์ฟเวอร์แล้ว");
  const printButton = page.getByRole("button", { name: "พิมพ์กระดาษ 80 มม.", exact: true });
  await expect(page.locator("footer.bottom").getByRole("button", { name: "พิมพ์กระดาษ 80 มม.", exact: true })).toBeVisible();
  await expect(printButton).toBeEnabled();
  await expect(page.locator(".catalog-actions h2")).toHaveText("เลือกสินค้า");
  const receipts = await (await page.request.get("/api/receipts")).json();
  const saved = receipts.find((r: { body: { buyer: string } }) => r.body.buyer === "ทิพสุคนธ์ สิงคะกุล");
  expect(saved).toBeTruthy();
  const response = await page.request.put(`/api/receipts/${saved.id}`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { version: saved.version, draft: { ...saved.body, buyer: "edited buyer" } },
  });
  expect(response.ok()).toBeTruthy();
  expect((await response.json()).body.buyer).toBe("ทิพสุคนธ์ สิงคะกุล");
  for (let i = 0; i < 10; i++) {
    await page.getByRole("button", { name: /กระดาษรีไซเคิล ＋/ }).click();
  }
  const region = page.getByRole("region", { name: "รายการสินค้าที่เลือก" });
  await expect(region.locator(".cart-item")).toHaveCount(11);
  await expect(page.locator(".cart-total strong")).toHaveText("170.00 ฿");
  const scroll = await region.evaluate((element) => {
    const total = element.parentElement!.querySelector(".cart-total")!;
    const before = total.getBoundingClientRect().top;
    element.scrollTop = element.scrollHeight;
    return { overflow: element.scrollHeight > element.clientHeight, scrolled: element.scrollTop > 0, fixed: total.getBoundingClientRect().top === before, above: total.getBoundingClientRect().bottom <= element.getBoundingClientRect().top };
  });
  expect(scroll).toEqual({ overflow: true, scrolled: true, fixed: true, above: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({ path: `test-results/pos-${test.info().project.name}.png`, fullPage: true });
});
