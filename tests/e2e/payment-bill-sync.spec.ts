import { test, expect } from "@playwright/test";
test("uncertain Flow bill update shows recovery, locks editing, and retries before pending", async ({
  page,
}) => {
  const id = "33333333-3333-4333-8333-333333333333";
  let posts = 0;
  const payment = {
    id,
    paymentNo: "QA-FLOW-BILL",
    status: "returned",
    version: 4,
    recipientName: "บัญชีทดสอบ",
    bankName: "ธนาคารทดสอบ",
    accountNumber: "0012345678",
    amount: "100.10",
    description: "Synthetic only",
    createdBy: "synthetic-editor",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceDocumentId: "44444444-4444-4444-8444-444444444444",
    sourceReference: "QA-SOURCE",
    reason: "แก้บัญชี",
    paidAt: null,
    paidBy: null,
    confirmedAt: null,
  };
  let sync = {
    state: "uncertain",
    code: "timeout",
    updatedAt: new Date().toISOString(),
    syncedAt: null as string | null,
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/me")
      return route.fulfill({
        json: { id: payment.createdBy, role: "editor", company: "synthetic" },
      });
    if (request.method() === "GET" && url.pathname === "/api/payments/" + id)
      return route.fulfill({
        json: {
          payment,
          flowBillBankSync: sync,
          attachments: [],
          events: [],
          capabilities: {
            canEdit: false,
            canSubmit: payment.status === "returned",
            canCancel: false,
            canReturn: false,
            canConfirmPaid: false,
          },
        },
      });
    if (
      request.method() === "POST" &&
      url.pathname === "/api/payments/" + id + "/submit"
    ) {
      posts++;
      payment.status = "pending";
      payment.version++;
      sync = {
        ...sync,
        state: "synced",
        code: "",
        syncedAt: new Date().toISOString(),
      };
      return route.fulfill({ json: { payment } });
    }
    return route.abort();
  });
  await page.goto("/payments/" + id);
  const panel = page.getByRole("region", {
    name: "ข้อมูลบัญชีในบิล FlowAccount",
    exact: true,
  });
  await expect(panel).toContainText("ยังยืนยันผลไม่ได้");
  await expect(panel).toContainText("เฉพาะหมายเหตุของบิลนี้");
  await expect(
    page.getByRole("button", { name: "แก้ไขข้อมูล", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }).click();
  await expect(panel).toContainText("อัปเดตหมายเหตุบิล FlowAccount สำเร็จแล้ว");
  await expect(
    page.getByRole("button", { name: "ส่งคำขอจ่าย", exact: true }),
  ).toHaveCount(0);
  expect(posts).toBe(1);
});
