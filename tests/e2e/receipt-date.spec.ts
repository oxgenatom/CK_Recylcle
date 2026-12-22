import { test, expect, type APIRequestContext } from "@playwright/test";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
async function login(request: APIRequestContext, user = "mock-user") {
  const csrf = await (await request.get("/api/auth/csrf")).json();
  await request.post("/api/auth/callback/credentials", {
    form: {
      csrfToken: csrf.csrfToken,
      user,
      callbackUrl: origin,
      json: "true",
    },
  });
}
test("date style previews and persists, then formats existing bills and exports without changing their dates or references", async ({
  page,
}, info) => {
  await login(page.request);
  const original = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  const response = await page.request.post("/api/receipts", {
    headers: { Origin: origin },
    data: {
      supplierId: "101",
      buyer: "test",
      date: "2026-12-11",
      reference: "",
      notes: "",
      warehouse: "",
      po: "",
      vatMode: "none",
      discount: "0",
      items: [{ productId: "201", quantity: "1", price: "8.50" }],
    },
  });
  expect(response.ok()).toBeTruthy();
  const receipt = await response.json();
  try {
    await page.goto("/settings/receipts");
    const select = page.getByLabel("รูปแบบวันที่", { exact: true });
    await expect(select).toHaveValue("iso");
    await select.selectOption("thai-long");
    await expect(page.locator(".receipt-preview")).toContainText(
      /วันที่: \d{1,2} [ก-๙]+ \d{4}/,
    );
    await expect(page.locator(".receipt-preview dl")).toContainText("ยอดรวม");
    await expect(page.locator(".receipt-preview")).not.toContainText(/VAT/i);
    await page
      .getByRole("button", { name: "บันทึกการตั้งค่า", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      "บันทึกการตั้งค่าบิลแล้ว",
    );
    await page.reload();
    await expect(select).toHaveValue("thai-long");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await page.screenshot({
      path: info.outputPath("thai-date-setting.png"),
      fullPage: true,
    });
    await page.goto("/receipts/" + receipt.id + "/view");
    const sheet = page.locator(".receipt80");
    await expect(sheet).toContainText("วันที่: 11 ธันวาคม 2569");
    await expect(sheet.locator("dl")).toContainText("ยอดรวม");
    await expect(sheet).not.toContainText("ฐานภาษี");
    await expect(sheet).not.toContainText(/VAT/i);
    await expect(page.locator(".receipt-image-sheet")).not.toContainText(/VAT/i);
    const save = page.getByRole("button", {
      name: "บันทึกรูปภาพ",
      exact: true,
    });
    await expect(save).toBeEnabled();
    const promise = page.waitForEvent("download");
    await save.click();
    expect((await promise).suggestedFilename()).toBe(
      receipt.body.reference + ".png",
    );
    await page.emulateMedia({ media: "print" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("11 ธันวาคม 2569");
    await expect(sheet).not.toContainText(/VAT/i);
    await page.emulateMedia({ media: "screen" });
    const unchanged = await (
      await page.request.get("/api/receipts/" + receipt.id)
    ).json();
    expect(unchanged.body.date).toBe("2026-12-11");
    expect(unchanged.body.reference).toBe(receipt.body.reference);
    await page.goto("/settings/receipts");
    await select.selectOption("iso");
    await page
      .getByRole("button", { name: "บันทึกการตั้งค่า", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      "บันทึกการตั้งค่าบิลแล้ว",
    );
    await page.goto("/receipts/" + receipt.id + "/view");
    await expect(sheet).toContainText("วันที่: 2026-12-11");
  } finally {
    const current = await (
      await page.request.get("/api/settings/receipts")
    ).json();
    expect(
      (
        await page.request.put("/api/settings/receipts", {
          headers: { Origin: origin },
          data: { settings: original.settings, version: current.version },
        })
      ).ok(),
    ).toBeTruthy();
  }
});
test("date style validates supported values and remains read-only for editors", async ({
  page,
}) => {
  await login(page.request);
  const config = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  expect(
    (
      await page.request.put("/api/settings/receipts", {
        headers: { Origin: origin },
        data: {
          settings: { ...config.settings, dateFormat: "unsupported" },
          version: config.version,
        },
      })
    ).status(),
  ).toBe(400);
  await login(page.request, "mock-editor");
  await page.goto("/settings/receipts");
  await expect(page.getByLabel("รูปแบบวันที่", { exact: true })).toBeDisabled();
  expect(
    (
      await page.request.put("/api/settings/receipts", {
        headers: { Origin: origin },
        data: {
          settings: { ...config.settings, dateFormat: "thai-long" },
          version: config.version,
        },
      })
    ).status(),
  ).toBe(403);
});
