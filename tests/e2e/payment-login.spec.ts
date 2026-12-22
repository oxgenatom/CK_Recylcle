import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";

// Synthetic credentials only: scripts/mock-server.ts seeds them exclusively
// into the CK_E2E ephemeral mock database, never into real account storage.
const fixturePassword = "Synthetic-E2E-Password-2026!";
const changedPassword = "Synthetic-E2E-Changed-Password-2026!";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
async function callbackLogin(
  request: APIRequestContext,
  provider: "credentials" | "password",
  fields: Record<string, string>,
) {
  const csrf = await (await request.get("/api/auth/csrf")).json();
  const response = await request.post("/api/auth/callback/" + provider, {
    form: {
      csrfToken: csrf.csrfToken,
      ...fields,
      callbackUrl: origin,
      json: "true",
    },
  });
  expect(response.ok()).toBeTruthy();
}
async function passwordForm(page: Page, username: string, password: string) {
  await page.getByLabel("ชื่อผู้ใช้", { exact: true }).fill(username);
  await page.getByLabel("รหัสผ่าน", { exact: true }).fill(password);
  await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
}
function post(request: APIRequestContext, route: string, body: unknown) {
  return request.post(route, {
    headers: { Origin: origin, "Idempotency-Key": randomUUID() },
    data: body,
  });
}

test("password admin login restores LINE payment confirmation intent and admin role", async ({
  page,
  playwright,
}) => {
  const setup = await playwright.request.newContext();
  await callbackLogin(setup, "credentials", { user: "mock-user" });
  const create = await post(setup, "/api/payments", {
    recipientName: "ผู้รับสำหรับทดสอบล็อกอิน",
    bankName: "ธนาคารจำลอง",
    accountNumber: "0012345678",
    amount: "125.50",
    description: "ทดสอบล็อกอินจริง ไม่มีการโอนเงินจริง",
  });
  expect(create.status()).toBe(201);
  const draft = (await create.json()).payment;
  const submit = await post(setup, `/api/payments/${draft.id}/submit`, {
    version: draft.version,
  });
  expect(submit.ok()).toBeTruthy();
  await setup.dispose();

  const returnTo = `/payments/${draft.id}?action=confirm`;
  await page.goto("/login?returnTo=" + encodeURIComponent(returnTo));
  await passwordForm(page, "e2e-password-admin", fixturePassword);
  await page.waitForURL(origin + returnTo);
  await expect(
    page.getByRole("heading", { name: "ยืนยันว่าโอนเงินแล้ว", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "แจ้งโอนแล้ว", exact: true }),
  ).toBeVisible();
  const actor = await (await page.request.get("/api/me")).json();
  expect(actor.id).toBe("password|test-admin");
  expect(actor.role).toBe("admin");
  // A deep link opened by GET must leave the payment pending.
  const detail = await (
    await page.request.get(`/api/payments/${draft.id}`)
  ).json();
  expect(detail.payment.status).toBe("pending");
  expect(
    detail.events.filter(
      (event: { action: string }) => event.action === "confirm-paid",
    ),
  ).toHaveLength(0);
});

test("password employee first change preserves returnTo through logout and re-login", async ({
  page,
  playwright,
}, testInfo) => {
  const admin = await playwright.request.newContext();
  await callbackLogin(admin, "password", {
    username: "e2e-password-admin",
    password: fixturePassword,
  });
  const reset = await post(admin, "/api/accounts", {
    action: "reset",
    identity: "password|test-editor",
    password: fixturePassword,
  });
  expect(reset.ok()).toBeTruthy();
  await admin.dispose();

  const returnTo = "/payments/new?from=first-login-" + testInfo.project.name;
  await page.goto("/login?returnTo=" + encodeURIComponent(returnTo));
  await passwordForm(page, "e2e-password-editor", fixturePassword);
  await page.waitForURL(
    (url) =>
      url.pathname === "/account" &&
      url.searchParams.get("returnTo") === returnTo,
  );
  await expect(
    page.getByText("ต้องเปลี่ยนรหัสผ่านก่อนเริ่มใช้งาน", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("รหัสผ่านเดิม", { exact: true }).fill(fixturePassword);
  await page
    .getByLabel("รหัสผ่านใหม่ อย่างน้อย 12 ตัวอักษร", { exact: true })
    .fill(changedPassword);
  await page
    .getByRole("button", { name: "เปลี่ยนรหัสผ่าน", exact: true })
    .click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/login" &&
      url.searchParams.get("returnTo") === returnTo,
  );
  await passwordForm(page, "e2e-password-editor", changedPassword);
  await page.waitForURL(origin + returnTo);
  await expect(
    page.getByRole("heading", { name: "สร้างรายการจ่ายเงิน", exact: true }),
  ).toBeVisible();
  const actor = await (await page.request.get("/api/me")).json();
  expect(actor.id).toBe("password|test-editor");
  expect(actor.role).toBe("editor");
  await expect(
    page.getByRole("link", { name: "รายการรอโอน", exact: true }),
  ).toHaveCount(0);
  const forbidden = await page.request.get("/api/settings/line");
  expect(forbidden.status()).toBe(403);
});
