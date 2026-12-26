import {
  test,
  expect,
  type APIRequestContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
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
async function post(request: APIRequestContext, path: string, data: unknown) {
  const response = await request.post(path, {
    data,
    headers: { Origin: origin, "Idempotency-Key": randomUUID() },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function correctBillOnPage(
  page: Page,
  testInfo: TestInfo,
  correctingUser: string,
) {
  await login(page.request, "mock-editor");
  const bank = {
    name: "ธนาคารทดสอบ",
    accountName: "บัญชีทดสอบ",
    accountNumber: "0012345678",
    branch: "",
  };
  const draft = await post(page.request, "/api/receipts", {
    supplierId: "101",
    buyer: "Test",
    date: "2026-12-26",
    reference: "",
    notes: "คงหมายเหตุเดิม",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    bank,
    items: [{ productId: "201", quantity: "2", price: "8.50" }],
  });
  await login(page.request, "mock-user");
  await post(page.request, `/api/receipts/${draft.id}/submit`, {
    version: draft.version,
  });
  const original = await (
    await page.request.get(`/api/receipts/${draft.id}`)
  ).json();
  await login(page.request, "mock-editor");
  const { payment } = await post(page.request, "/api/payments", {
    sourceDocumentId: draft.id,
    recipientName: bank.accountName,
    bankName: bank.name,
    accountNumber: bank.accountNumber,
    amount: "17.00",
    description: "ทดสอบแก้รายการสินค้า",
  });
  const route = `/api/payments/${payment.id}`;
  const sent = await post(page.request, route + "/submit", {
    version: payment.version,
  });
  await login(page.request, "mock-user");
  await post(page.request, route + "/return", {
    version: sent.payment.version,
    reason: "ใส่สินค้าผิด",
  });
  await login(page.request, correctingUser);
  if (correctingUser === "mock-user") {
    await page.goto("/payments/history?status=returned");
    await page.locator(`a[href="/payments/${payment.id}"]`).click();
  } else {
    await page.goto(`/payments/${payment.id}`);
  }
  if (correctingUser === "mock-user") {
    await expect(
      page.getByRole("button", { name: "แก้ไขข้อมูล", exact: true }),
    ).toHaveCount(0);
  }
  const panel = page.getByRole("region", {
    name: "แก้รายการสินค้าในบิลเดิม",
  });
  await panel
    .getByRole("button", { name: "แก้รายการสินค้า จำนวน และราคา" })
    .click();
  await panel.getByLabel("สินค้า 1", { exact: true }).selectOption("202");
  await panel.getByLabel("จำนวน 1", { exact: true }).fill("2.5");
  await panel.getByLabel("ราคา 1", { exact: true }).fill("12.3456");
  await panel
    .getByLabel("เหตุผลที่แก้บิล")
    .fill("แก้สินค้า จำนวน และราคาที่กรอกผิด");
  await expect(panel).toContainText("ยอดหลังแก้ 30.86 บาท");
  await expect(
    page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: testInfo.outputPath("edit-products.png"),
    fullPage: true,
  });
  await panel.getByRole("button", { name: "บันทึกร่างแก้บิล" }).click();
  await expect(panel).toContainText("เตรียมแก้บิลแล้ว");
  await page.reload();
  await expect(panel).toContainText(
    "ยอดบิลปัจจุบัน 17.00 บาท → ยอดหลังแก้ 30.86 บาท",
  );
  const staged = await (await page.request.get(route)).json();
  expect(staged.payment.amount).toBe("17.00");
  expect(
    (await (await page.request.get(`/api/receipts/${draft.id}`)).json()).body,
  ).toEqual(original.body);
  const csrf = await page.request.post(route + "/bill-items", {
    data: {},
    headers: { Origin: "https://invalid.example" },
  });
  expect(csrf.status()).toBe(403);
  const submittedResponse = page.waitForResponse(
    (r) =>
      r.url().endsWith(route + "/submit") && r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "ส่งแก้บิลเดิมและส่งคำขอจ่าย", exact: true })
    .click();
  const response = await submittedResponse;
  expect(response.ok(), await response.text()).toBeTruthy();
  await expect(
    page.getByRole("button", {
      name: "ส่งแก้บิลเดิมและส่งคำขอจ่าย",
      exact: true,
    }),
  ).toHaveCount(0);
  const final = await (await page.request.get(route)).json();
  expect(final.payment.amount).toBe("30.86");
  expect(final.payment.status).toBe("pending");
  expect(final.payment.createdBy).toBe("mock-editor");
  expect(
    final.events.find(
      (e: { action: string }) => e.action === "bill-items-synced",
    ).actor,
  ).toBe(correctingUser);
  const updated = await (
    await page.request.get(`/api/receipts/${draft.id}`)
  ).json();
  expect(updated.flow_id).toBe(original.flow_id);
  expect(updated.flow_number).toBe(original.flow_number);
  expect(updated.body.reference).toBe(original.body.reference);
  expect(updated.body.notes).toBe(original.body.notes);
  expect(updated.body.items[0].productId).toBe("202");
  expect(updated.body.items[0].quantity).toBe("2.5");
  expect(updated.body.items[0].price).toBe("12.3456");
  expect(updated.totals.total).toBe("30.86");
  expect(final.payment.sourceVersion).toBe(updated.version);
  await page.goto(`/receipts/${draft.id}/view?payment=${payment.id}`);
  await expect(page.locator(".receipt80")).toContainText("30.86");
  await expect(page.locator(".receipt80")).toContainText("12.3456");
  await expect(page.locator(".receipt80")).toContainText(
    original.body.reference,
  );
  await page.screenshot({
    path: testInfo.outputPath("corrected-receipt.png"),
    fullPage: true,
  });
}
for (const correctingUser of ["mock-editor", "mock-user"]) {
  test(`${correctingUser} corrects products, quantity and price on an employee's returned bill and resubmits the same bill`, async ({
    page,
  }, testInfo) => correctBillOnPage(page, testInfo, correctingUser));
}

test("uncertain product corrections freeze financial edits and expose recovery rather than creating another bill", async ({
  page,
}) => {
  const id = "55555555-5555-4555-8555-555555555555";
  let submitted = false;
  const payment = {
    id,
    paymentNo: "TEST-UNCERTAIN",
    status: "returned",
    version: 4,
    recipientName: "Test",
    bankName: "Bank",
    accountNumber: "0012345678",
    amount: "17.00",
    description: "Test",
    createdBy: "test-editor",
    createdAt: new Date().toISOString(),
    sourceDocumentId: "66666666-6666-4666-8666-666666666666",
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me")
      return route.fulfill({
        json: { id: "test-editor", role: "editor", company: "mock-company" },
      });
    if (path === `/api/payments/${id}/bill-items`)
      return route.fulfill({
        json: {
          reference: "ME-TEST",
          flowNumber: "RI-SAME",
          sourceVersion: 1,
          items: [
            {
              productId: "201",
              product: { name: "แก้ว", unit: "กก." },
              quantity: "2",
              price: "15",
            },
          ],
          products: [],
          vatMode: "none",
          discount: "0",
          totals: { total: "30.00" },
          originalTotals: { total: "17.00" },
          reason: "แก้ราคา",
          state: "uncertain",
          canEdit: false,
        },
      });
    if (path === `/api/payments/${id}/submit`) {
      submitted = true;
      payment.status = "pending";
      payment.amount = "30.00";
      return route.fulfill({ json: { payment } });
    }
    if (path === `/api/payments/${id}`)
      return route.fulfill({
        json: {
          payment,
          attachments: [],
          events: [],
          billItemsSync: {
            state: submitted ? "synced" : "uncertain",
            updatedAt: "test",
          },
          capabilities: {
            canEdit: false,
            canCancel: false,
            canSubmit: !submitted,
            canReturn: false,
            canConfirmPaid: false,
          },
        },
      });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/payments/${id}`);
  await expect(
    page.getByRole("region", { name: "แก้รายการสินค้าในบิลเดิม" }),
  ).toContainText("ยังยืนยันผลไม่ได้");
  await expect(
    page.getByRole("button", {
      name: "แก้รายการสินค้า จำนวน และราคา",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "ยกเลิกรายการ", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "ส่งแก้บิลเดิมและส่งคำขอจ่าย", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "แก้รายการสินค้าในบิลเดิม" }),
  ).toHaveCount(0);
  expect(submitted).toBe(true);
});
