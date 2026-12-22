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
function post(
  request: APIRequestContext,
  path: string,
  data: unknown,
  key = randomUUID(),
) {
  return request.post(path, {
    headers: { Origin: origin, "Idempotency-Key": key },
    data,
  });
}
test("employee submits; admin records private slip and paid history survives reload", async ({
  page,
  playwright,
}) => {
  await login(page.request, "mock-editor");
  const input = {
    recipientName: "ผู้รับทดสอบ E2E",
    bankName: "ธนาคารทดสอบ",
    accountNumber: "0012345678",
    amount: "3034.70",
    description: "ทดสอบระบบจ่าย ไม่มีโอนเงินจริง",
  };
  const createKey = randomUUID();
  const created = await post(page.request, "/api/payments", input, createKey);
  expect(created.status()).toBe(201);
  const { payment: draft } = await created.json();
  const repeat = await (
    await post(page.request, "/api/payments", input, createKey)
  ).json();
  expect(repeat.payment.id).toBe(draft.id);
  const submitted = await post(
    page.request,
    `/api/payments/${draft.id}/submit`,
    { version: draft.version },
  );
  expect(submitted.ok()).toBeTruthy();
  const { payment: pending } = await submitted.json();
  expect(pending.status).toBe("pending");
  expect(
    (
      await post(page.request, `/api/payments/${pending.id}/confirm-paid`, {
        version: pending.version,
        slipAttachmentId: randomUUID(),
        paidAt: new Date().toISOString(),
        acknowledged: true,
      })
    ).status(),
  ).toBe(403);
  await page.goto(`/payments/${pending.id}`);
  await expect(
    page.getByRole("heading", { name: pending.paymentNo }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("ผู้รับทดสอบ E2E", { exact: true }).first(),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  const outsider = await playwright.request.newContext();
  await login(outsider, "mock-user");
  const outsiderCreated = await (
    await post(outsider, "/api/payments", {
      ...input,
      recipientName: "รายการของแอดมิน",
    })
  ).json();
  expect(
    (
      await page.request.get(`/api/payments/${outsiderCreated.payment.id}`)
    ).status(),
  ).toBe(404);
  const upload = await outsider.post(
    `/api/payments/${pending.id}/attachments`,
    {
      headers: { Origin: origin },
      multipart: {
        type: "slip",
        file: {
          name: "slip.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from(
            "%PDF-1.4\n% mock slip for automated test\n%%EOF",
          ),
        },
      },
    },
  );
  expect(upload.status()).toBe(201);
  const { attachment } = await upload.json();
  const confirmBody = {
    version: pending.version,
    slipAttachmentId: attachment.id,
    paidAt: new Date().toISOString(),
    acknowledged: true,
  };
  const confirmKey = randomUUID();
  const confirmed = await post(
    outsider,
    `/api/payments/${pending.id}/confirm-paid`,
    confirmBody,
    confirmKey,
  );
  expect(confirmed.ok()).toBeTruthy();
  expect((await confirmed.json()).payment.status).toBe("paid");
  expect(
    (
      await post(
        outsider,
        `/api/payments/${pending.id}/confirm-paid`,
        confirmBody,
        confirmKey,
      )
    ).ok(),
  ).toBeTruthy();
  const detail = await (
    await outsider.get(`/api/payments/${pending.id}`)
  ).json();
  expect(
    detail.events.filter(
      (e: { action: string }) => e.action === "confirm-paid",
    ),
  ).toHaveLength(1);
  expect(detail.payment.accountNumber).toBe("0012345678");
  expect(detail.payment.amount).toBe("3034.70");
  const download = await page.request.get(
    `/api/payments/${pending.id}/attachments/${attachment.id}`,
  );
  expect(download.ok()).toBeTruthy();
  expect(download.headers()["cache-control"]).toContain("no-store");
  expect(
    (
      await outsider.get(
        `/api/payments/${outsiderCreated.payment.id}/attachments/${attachment.id}`,
      )
    ).status(),
  ).toBe(404);
  await page.goto(`/payments/${pending.id}?action=confirm`);
  await expect(
    page.getByRole("button", { name: "ยืนยันโอนแล้ว", exact: true }),
  ).toHaveCount(0);
  const history = await (
    await outsider.get("/api/payments?scope=company&status=paid")
  ).json();
  expect(history.items.some((p: { id: string }) => p.id === pending.id)).toBe(
    true,
  );
  await outsider.dispose();
});

test("LINE is safely unconfigured without OA and employee cannot configure it", async ({
  page,
}) => {
  await login(page.request, "mock-editor");
  expect((await page.request.get("/api/settings/line")).status()).toBe(403);
  await login(page.request, "mock-user");
  const settings = await page.request.get("/api/settings/line");
  expect(settings.ok()).toBeTruthy();
  await page.goto("/settings/line");
  await expect(
    page.getByRole("heading", { name: /LINE/ }).first(),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("complete payment through employee and admin screens", async ({
  page,
}, testInfo) => {
  await login(page.request, "mock-editor");
  await page.goto("/payments/new");
  await page
    .getByLabel("ชื่อผู้รับ / ชื่อบัญชี")
    .fill("ทดสอบหน้าจอ " + testInfo.project.name);
  await page.getByLabel("ธนาคาร", { exact: false }).fill("ธนาคารทดสอบ");
  await page.getByLabel("เลขบัญชี", { exact: false }).fill("0012345678");
  await page.getByLabel("ยอดโอน (บาท)", { exact: false }).fill("1250.25");
  await page
    .getByLabel("รายละเอียดการจ่าย", { exact: false })
    .fill("ทดลองหน้าจอเท่านั้น ไม่มีการโอนเงินจริง");
  await page
    .getByRole("button", { name: "บันทึกฉบับร่าง", exact: true })
    .click();
  await page.waitForURL(/\/payments\/[0-9a-f-]+$/);
  const detailUrl = page.url();
  await page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }),
  ).toHaveCount(0);
  await login(page.request, "mock-user");
  await page.goto(detailUrl + "?action=confirm");
  await expect(
    page.getByRole("heading", { name: "ยืนยันว่าโอนเงินแล้ว", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("แนบสลิปการโอน", { exact: false })
    .setInputFiles({
      name: "ui-slip.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% UI test slip\n%%EOF"),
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
  await expect(
    page.getByRole("heading", { name: "ยืนยันว่าโอนเงินแล้ว", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("✓ โอนแล้ว", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "ui-slip.pdf", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("payment-paid.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("payment-paid-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 320, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("existing receipt prefills locked payment details and blocks duplicate requests", async ({
  page,
}) => {
  await login(page.request, "mock-user");
  const draft = await (
    await post(page.request, "/api/receipts", {
      supplierId: "101",
      buyer: "QA source payment",
      date: "2026-12-03",
      reference: "",
      notes: "",
      warehouse: "",
      po: "",
      vatMode: "none",
      discount: "0",
      bank: {
        name: "ธนาคารทดสอบ",
        accountName: "เจ้าของบัญชีบิลเดิม",
        accountNumber: "0012345678",
        branch: "",
      },
      items: [{ productId: "201", quantity: "2", price: "8.50" }],
    })
  ).json();
  const sent = await post(page.request, `/api/receipts/${draft.id}/submit`, {
    version: draft.version,
  });
  expect(sent.ok()).toBeTruthy();
  let source = await (
    await page.request.get(`/api/receipts/${draft.id}`)
  ).json();
  const refreshed = await post(
    page.request,
    `/api/receipts/${draft.id}/refresh-status`,
    { version: source.version },
  );
  expect(refreshed.ok()).toBeTruthy();
  source = await (await page.request.get(`/api/receipts/${draft.id}`)).json();
  expect(source.flow_document_status).toBe("active");
  await page.goto(`/payments/new?sourceDocumentId=${draft.id}`);
  await expect(page.getByLabel("ชื่อผู้รับ / ชื่อบัญชี")).toHaveValue(
    "เจ้าของบัญชีบิลเดิม",
  );
  await expect(page.getByLabel("ชื่อผู้รับ / ชื่อบัญชี")).toBeDisabled();
  await expect(page.getByLabel("ยอดโอน (บาท)", { exact: false })).toHaveValue(
    "17.00",
  );
  await expect(page.getByLabel("เลขบัญชี", { exact: false })).toBeDisabled();
  await page
    .getByRole("button", { name: "บันทึกฉบับร่าง", exact: true })
    .click();
  await page.waitForURL(/\/payments\/[0-9a-f-]+$/);
  const linkedId = page.url().split("/").pop();
  const linked = await (
    await page.request.get(`/api/payments/${linkedId}`)
  ).json();
  expect(linked.payment.sourceDocumentId).toBe(draft.id);
  const duplicated = await post(page.request, "/api/payments", {
    sourceDocumentId: draft.id,
    recipientName: "เจ้าของบัญชีบิลเดิม",
    bankName: "ธนาคารทดสอบ",
    accountNumber: "0012345678",
    amount: "17.00",
    description: "คำขอซ้ำ",
  });
  expect(duplicated.status()).toBe(409);
});
