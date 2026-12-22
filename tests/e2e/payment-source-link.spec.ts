import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
async function login(request: APIRequestContext, user: string) {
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
function post(request: APIRequestContext, path: string, data: unknown) {
  return request.post(path, {
    headers: { Origin: origin, "Idempotency-Key": randomUUID() },
    data,
  });
}

test("payment opens its exact source receipt and products in a new tab, including after reload", async ({
  page,
}, testInfo) => {
  await login(page.request, "mock-editor");
  const response = await post(page.request, "/api/receipts", {
    supplierId: "101",
    buyer: "ตรวจบิลต้นทาง",
    date: "2026-12-22",
    reference: "",
    notes: "ตรวจสินค้าจากหน้าจ่ายเงิน",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    bank: {
      name: "ธนาคารทดสอบ",
      accountName: "บัญชีทดสอบ",
      accountNumber: "0012345678",
      branch: "",
    },
    items: [{ productId: "201", quantity: "2", price: "8.50" }],
  });
  expect(response.ok()).toBeTruthy();
  const source = await response.json();
  await login(page.request, "mock-user");
  const synced = await post(page.request, `/api/receipts/${source.id}/submit`, {
    version: source.version,
  });
  expect(synced.ok()).toBeTruthy();
  await login(page.request, "mock-editor");
  const created = await post(page.request, "/api/payments", {
    sourceDocumentId: source.id,
    recipientName: "บัญชีทดสอบ",
    bankName: "ธนาคารทดสอบ",
    accountNumber: "0012345678",
    amount: "17.00",
    description: "ตรวจรายการสินค้าก่อนจ่าย",
  });
  expect(created.status()).toBe(201);
  const { payment } = await created.json();

  for (const user of ["mock-editor", "mock-user"]) {
    await login(page.request, user);
    await page.goto(`/payments/${payment.id}`);
    const summary = page
      .getByRole("heading", { name: "รายละเอียดการจ่าย", exact: true })
      .locator("..")
      .locator("..");
    for (const label of ["ผู้ทำรายการ", "แจ้งเตือน LINE", "ยืนยันโดย"])
      await expect(
        summary.locator("dt").filter({ hasText: label }),
      ).toHaveCount(0);
    const link = page.getByRole("link", {
      name: /เปิดบิล .* เพื่อตรวจสอบรายการสินค้า/,
    });
    await expect(link).toHaveAttribute(
      "href",
      `/receipts/${source.id}/view?payment=${payment.id}`,
    );
    const popupPromise = page.waitForEvent("popup");
    await link.click();
    const receipt = await popupPromise;
    const sheet = receipt.getByRole("region", {
      name: /ใบรับสินค้าสำหรับพิมพ์/,
    });
    await expect(sheet).toContainText("เลขที่เอกสาร: " + source.body.reference);
    await expect(sheet.locator(".print-item")).toContainText(
      "1. " + source.body.items[0].product.name,
    );
    await expect(sheet.locator(".print-item")).toContainText("2 กก. × 8.50");
    await expect(sheet.locator("dl")).toContainText("17.00");
    await expect(
      receipt.getByRole("link", { name: "กลับหน้ารายการจ่าย", exact: false }),
    ).toHaveAttribute("href", `/payments/${payment.id}`);
    await expect(receipt.locator("input, textarea, select")).toHaveCount(0);
    await receipt.emulateMedia({ media: "print" });
    await expect(sheet).toBeVisible();
    await expect(
      receipt.getByRole("button", { name: "พิมพ์ใบรับสินค้า", exact: true }),
    ).toBeHidden();
    await receipt.emulateMedia({ media: "screen" });
    await receipt.reload();
    await expect(sheet).toContainText("เลขที่เอกสาร: " + source.body.reference);
    expect(
      await receipt.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await receipt.screenshot({
      path: testInfo.outputPath("receipt-view.png"),
      fullPage: true,
    });
    await receipt.close();
    await expect(page).toHaveURL(new RegExp(`/payments/${payment.id}$`));
  }
  await page.screenshot({
    path: testInfo.outputPath("payment-source-link.png"),
    fullPage: true,
  });
});

test("unlinked payments have no invented source link and unavailable receipts show an error", async ({
  page,
}) => {
  await login(page.request, "mock-user");
  const result = await post(page.request, "/api/payments", {
    recipientName: "รายการไม่ผูกบิล",
    bankName: "ทดสอบ",
    accountNumber: "0012345678",
    amount: "100.00",
    description: "รายการทดสอบ",
  });
  expect(result.status()).toBe(201);
  const { payment } = await result.json();
  await page.goto(`/payments/${payment.id}`);
  await expect(
    page.getByRole("heading", { name: "รายละเอียดการจ่าย", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /เพื่อตรวจสอบรายการสินค้า/ }),
  ).toHaveCount(0);
  await page.goto("/receipts/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/view");
  await expect(page.getByRole("alert").first()).toContainText("ไม่พบเอกสาร");
  await expect(page.getByText("stale test", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "พิมพ์ใบรับสินค้า", exact: true }),
  ).toBeDisabled();
});

test("receipt view requires login and preserves the requested bill through sign-in", async ({
  page,
}) => {
  const target =
    "/receipts/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/view?payment=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await page.goto(target);
  await page.waitForURL(/\/login\?returnTo=/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe(target);
  await expect(page.locator(".receipt80")).toHaveCount(0);
});

test("receipt view uses saved bill settings for its header, footer, reference label and print width", async ({
  page,
}) => {
  await login(page.request, "mock-user");
  const original = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  try {
    const configured = await page.request.put("/api/settings/receipts", {
      headers: { Origin: origin },
      data: {
        version: original.version,
        settings: {
          ...original.settings,
          companyName: "บริษัทหัวบิลทดสอบ",
          headerText: "ที่อยู่จากการตั้งค่า",
          footerText: "ท้ายบิลจากการตั้งค่า",
          referenceLabel: "เลขที่ใบรับสินค้า",
          paperWidth: "58",
        },
      },
    });
    expect(configured.ok()).toBeTruthy();
    const response = await post(page.request, "/api/receipts", {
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
    });
    const source = await response.json();
    expect(response.ok()).toBeTruthy();
    await page.goto(`/receipts/${source.id}/view`);
    const sheet = page.locator(".receipt80");
    for (const text of [
      "บริษัทหัวบิลทดสอบ",
      "ที่อยู่จากการตั้งค่า",
      "ท้ายบิลจากการตั้งค่า",
      "เลขที่ใบรับสินค้า: " + source.body.reference,
    ])
      await expect(sheet).toContainText(text);
    await page.emulateMedia({ media: "print" });
    await expect(sheet).toHaveCSS("width", /188\.9/);
  } finally {
    const current = await (
      await page.request.get("/api/settings/receipts")
    ).json();
    await page.request.put("/api/settings/receipts", {
      headers: { Origin: origin },
      data: { settings: original.settings, version: current.version },
    });
  }
});
