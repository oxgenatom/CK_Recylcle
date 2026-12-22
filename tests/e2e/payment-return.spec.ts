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
async function post(request: APIRequestContext, path: string, data: unknown) {
  return request.post(path, {
    headers: { Origin: origin, "Idempotency-Key": randomUUID() },
    data,
  });
}

test("admin confirms return; employee sees reason, corrects account and resubmits after reload", async ({
  page,
}, testInfo) => {
  await login(page.request, "mock-editor");
  const input = {
    recipientName: "ผู้รับทดสอบส่งกลับ",
    bankName: "ธนาคารทดสอบ",
    accountNumber: "0012345678",
    amount: "1250.25",
    description: "ทดสอบส่งกลับในฐานข้อมูลจำลอง",
  };
  const created = await post(page.request, "/api/payments", input);
  expect(created.status()).toBe(201);
  const { payment: draft } = await created.json();
  const submitted = await post(
    page.request,
    `/api/payments/${draft.id}/submit`,
    { version: draft.version },
  );
  expect(submitted.ok()).toBeTruthy();
  const route = `/api/payments/${draft.id}`;
  const url = `/payments/${draft.id}`;

  await login(page.request, "mock-user");
  await page.goto(url);
  await page.getByRole("button", { name: "ส่งกลับแก้ไข", exact: true }).click();
  const confirm = page.getByRole("button", {
    name: "ยืนยันส่งกลับ",
    exact: true,
  });
  await expect(confirm).toBeDisabled();
  await page
    .getByLabel("เหตุผล", { exact: false })
    .fill("เลขบัญชีผิด กรุณาแก้ไข");
  const returnedResponse = page.waitForResponse(
    (r) =>
      r.url().endsWith(route + "/return") && r.request().method() === "POST",
  );
  await confirm.click();
  expect((await returnedResponse).status()).toBe(200);
  await expect(confirm).toHaveCount(0);
  const returned = await (await page.request.get(route)).json();
  expect(returned.payment.status).toBe("returned");
  expect(returned.payment.reason).toBe("เลขบัญชีผิด กรุณาแก้ไข");
  expect(
    returned.events.filter((e: { action: string }) => e.action === "return"),
  ).toHaveLength(1);

  await login(page.request, "mock-editor");
  const ownList = await (
    await page.request.get("/api/payments?scope=mine&status=returned")
  ).json();
  expect(ownList.items.some((p: { id: string }) => p.id === draft.id)).toBe(
    true,
  );
  await page.goto(url);
  await page.reload();
  await expect(
    page.getByText("เลขบัญชีผิด กรุณาแก้ไข", { exact: true }).first(),
  ).toBeVisible();
  const detail = await (await page.request.get(route)).json();
  expect(detail.capabilities.canEdit).toBe(true);
  expect(detail.capabilities.canSubmit).toBe(true);
  await page.getByRole("button", { name: "แก้ไขข้อมูล", exact: true }).click();
  await page.getByLabel("เลขบัญชี", { exact: false }).fill("0098765432");
  await page.getByRole("button", { name: "บันทึกข้อมูล", exact: true }).click();
  await expect(page.getByText("0098765432", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("0098765432", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }),
  ).toHaveCount(0);
  await login(page.request, "mock-user");
  const final = await (await page.request.get(route)).json();
  expect(final.payment.status).toBe("pending");
  expect(final.payment.accountNumber).toBe("0098765432");
  expect(
    final.events.filter((e: { action: string }) => e.action === "submit"),
  ).toHaveLength(2);
  await page.goto(url);
  await expect(
    page.getByRole("button", { name: "ส่งกลับแก้ไข", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("resubmitted.png"),
    fullPage: true,
  });
});

test("returned source-linked request lets employee correct all bank details and admin confirm them", async ({
  page,
}, testInfo) => {
  await login(page.request, "mock-editor");
  const input = {
    recipientName: "ผู้รับทดสอบผูกบิล",
    bankName: "ธนาคารทดสอบ",
    accountNumber: "0012345678",
    amount: "17.00",
    description: "ทดสอบแก้บัญชีรายการผูกบิล",
  };
  const createdSource = await post(page.request, "/api/receipts", {
    supplierId: "101",
    buyer: "QA linked return",
    date: "2026-12-22",
    reference: "",
    notes: "",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    bank: {
      name: input.bankName,
      accountName: input.recipientName,
      accountNumber: input.accountNumber,
      branch: "",
    },
    items: [{ productId: "201", quantity: "2", price: "8.50" }],
  });
  expect(createdSource.status()).toBe(200);
  const source = await createdSource.json();
  await login(page.request, "mock-user");
  const sentSource = await post(
    page.request,
    `/api/receipts/${source.id}/submit`,
    { version: source.version },
  );
  expect(sentSource.ok()).toBeTruthy();
  const syncedSource = await (
    await page.request.get(`/api/receipts/${source.id}`)
  ).json();
  expect(syncedSource.status).toBe("synced");

  await login(page.request, "mock-editor");
  const created = await post(page.request, "/api/payments", {
    ...input,
    sourceDocumentId: source.id,
  });
  expect(created.status()).toBe(201);
  const { payment: draft } = await created.json();
  const route = `/api/payments/${draft.id}`;
  const url = `/payments/${draft.id}`;
  async function submitPayment() {
    const response = page.waitForResponse(
      (r) =>
        r.url().endsWith(route + "/submit") && r.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "ส่งคำขอจ่าย", exact: true })
      .click();
    const result = await response;
    expect(result.status(), await result.text()).toBe(200);
    await expect(
      page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }),
    ).toHaveCount(0);
  }
  await page.goto(url);
  await page.getByRole("button", { name: "แก้ไขข้อมูล", exact: true }).click();
  await expect(page.getByLabel("ชื่อผู้รับ / ชื่อบัญชี")).toBeDisabled();
  await expect(page.getByLabel("ธนาคาร", { exact: false })).toBeDisabled();
  await expect(page.getByLabel("เลขบัญชี", { exact: false })).toBeDisabled();
  await page
    .getByRole("button", { name: "ยกเลิกการแก้ไข", exact: true })
    .click();
  await submitPayment();

  await login(page.request, "mock-user");
  await page.goto(url);
  await page.getByRole("button", { name: "ส่งกลับแก้ไข", exact: true }).click();
  await page.getByLabel("เหตุผล", { exact: false }).fill("เลขบัญชีผิด");
  await page
    .getByRole("button", { name: "ยืนยันส่งกลับ", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "ยืนยันส่งกลับ", exact: true }),
  ).toHaveCount(0);

  await login(page.request, "mock-editor");
  await page.goto(url);
  await page.getByRole("button", { name: "แก้ไขข้อมูล", exact: true }).click();
  await expect(page.getByLabel("ชื่อผู้รับ / ชื่อบัญชี")).toBeEnabled();
  await expect(page.getByLabel("ธนาคาร", { exact: false })).toBeEnabled();
  await expect(
    page.getByLabel("ยอดโอน (บาท)", { exact: false }),
  ).toBeDisabled();
  const account = page.getByLabel("เลขบัญชี", { exact: false });
  await expect(account).toBeEnabled();
  await page.getByLabel("ชื่อผู้รับ / ชื่อบัญชี").fill("บัญชีรับเงินใหม่");
  await page.getByLabel("ธนาคาร", { exact: false }).fill("ธนาคารใหม่");
  await account.fill("0098765432");
  await page.screenshot({
    path: testInfo.outputPath("linked-account-edit.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "บันทึกข้อมูล", exact: true }).click();
  await expect(page.getByText("0098765432", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("0098765432", { exact: true })).toBeVisible();
  await expect(
    page.getByText("บัญชีรับเงินใหม่", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("ธนาคารใหม่", { exact: true })).toBeVisible();
  const original = await (
    await page.request.get(`/api/receipts/${source.id}`)
  ).json();
  expect(original.body.bank.accountNumber).toBe(input.accountNumber);
  expect(original.body.bank.accountName).toBe(input.recipientName);
  expect(original.body.bank.name).toBe(input.bankName);
  expect(original.version).toBe(syncedSource.version);
  const edited = await (await page.request.get(route)).json();
  expect(edited.payment.sourceDocumentId).toBe(source.id);
  expect(edited.payment.amount).toBe(input.amount);
  expect(
    edited.events.find((e: { action: string }) => e.action === "updated").detail
      .accountNumberChange,
  ).toEqual({ from: input.accountNumber, to: "0098765432" });
  expect(
    edited.events.find((e: { action: string }) => e.action === "updated").detail
      .bankDetailsChange,
  ).toEqual({
    from: {
      recipientName: input.recipientName,
      bankName: input.bankName,
      accountNumber: input.accountNumber,
    },
    to: {
      recipientName: "บัญชีรับเงินใหม่",
      bankName: "ธนาคารใหม่",
      accountNumber: "0098765432",
    },
  });
  await submitPayment();

  await login(page.request, "mock-user");
  await page.goto(url);
  await expect(page.getByText("0098765432", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "แจ้งโอนแล้ว", exact: true }).click();
  await page.getByLabel("แนบสลิปการโอน", { exact: false }).setInputFiles({
    name: "linked-return-slip.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% synthetic only\n%%EOF"),
  });
  await expect(
    page.getByLabel("เลือกสลิปที่จะใช้ยืนยัน", { exact: false }),
  ).toHaveValue(/.+/);
  await page
    .getByLabel("ฉันตรวจสอบชื่อ บัญชี ยอดเงิน และโอนผ่านธนาคารเรียบร้อยแล้ว")
    .check();
  await page
    .getByRole("button", { name: "ยืนยันโอนแล้ว", exact: true })
    .click();
  await expect(page.getByText("✓ โอนแล้ว", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("0098765432", { exact: true })).toBeVisible();
  expect((await (await page.request.get(route)).json()).payment.status).toBe(
    "paid",
  );
  await expect(
    page.getByText("บัญชีรับเงินใหม่", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("ธนาคารใหม่", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("linked-return-paid.png"),
    fullPage: true,
  });
});
