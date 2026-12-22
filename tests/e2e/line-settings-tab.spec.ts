import { test, expect, type Page } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";

const password = "Synthetic-E2E-Password-2026!";
const syntheticToken =
  "SYNTHETIC-LINE-ACCESS-TOKEN-FOR-LOCAL-E2E-ONLY-NOT-A-REAL-CREDENTIAL-0001";
const syntheticSecret = "0123456789abcdef0123456789abcdef";

async function login(page: Page, username: string) {
  await page.goto("/login?returnTo=%2Faccount");
  await page.getByLabel("ชื่อผู้ใช้", { exact: true }).fill(username);
  await page.getByLabel("รหัสผ่าน", { exact: true }).fill(password);
  await page.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/account");
  await expect(
    page.getByRole("heading", { name: "บัญชีผู้ใช้ CK Recycle", exact: true }),
  ).toBeVisible();
}

test("admin account LINE tab saves write-only credentials and preserves blanks without sending LINE", async ({
  page,
}, testInfo) => {
  await login(page, "e2e-line-admin");
  await expect(
    page.getByRole("tab", { name: "บัญชีและรหัสผ่าน", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("heading", { name: "เปลี่ยนรหัสผ่าน", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "ธนาคารผู้จำหน่าย", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "พนักงาน", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "ตั้งค่า LINE", exact: true }).click();
  const token = page.getByLabel("Channel access token", { exact: false });
  const secret = page.getByLabel("Channel secret", { exact: false });
  await expect(token).toBeEnabled();
  await expect(token).toHaveAttribute("type", "password");
  await expect(secret).toHaveAttribute("type", "password");
  const before = await (await page.request.get("/api/settings/line")).json();
  await token.fill(syntheticToken);
  await secret.fill(syntheticSecret);
  await page
    .getByLabel("URL ระบบ (HTTPS)", { exact: false })
    .fill("https://payments-e2e.example");
  await page
    .getByRole("button", { name: "บันทึกข้อมูลเชื่อมต่อ", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "บันทึกข้อมูลเชื่อมต่อแล้ว" }),
  ).toContainText("บันทึกข้อมูลเชื่อมต่อแล้ว");
  await expect(token).toHaveValue("");
  await expect(secret).toHaveValue("");

  const first = await (await page.request.get("/api/settings/line")).json();
  expect(first.hasAccessToken).toBe(true);
  expect(first.hasChannelSecret).toBe(true);
  expect(first.encryptionReady).toBe(true);
  expect(first.appBaseUrl).toBe("https://payments-e2e.example");
  expect(first.enabled).toBe(false);
  expect(first.stats.accepted).toBe(before.stats.accepted);
  expect(JSON.stringify(first)).not.toContain(syntheticToken);
  expect(JSON.stringify(first)).not.toContain(syntheticSecret);
  expect(
    await page.evaluate(
      ({ tokenValue, secretValue }) =>
        Object.values(localStorage).some(
          (value) => value.includes(tokenValue) || value.includes(secretValue),
        ),
      { tokenValue: syntheticToken, secretValue: syntheticSecret },
    ),
  ).toBe(false);
  expect(page.url()).not.toContain(syntheticToken);
  // Runtime webhook must resolve the encrypted DB secret (no LINE secrets in test env).
  const groupId = "C" + "7".repeat(32);
  const webhookBody = JSON.stringify({
    events: [
      {
        webhookEventId: randomUUID(),
        type: "message",
        source: { type: "group", groupId },
      },
    ],
  });
  const signature = createHmac("sha256", syntheticSecret)
    .update(webhookBody)
    .digest("base64");
  expect(
    (
      await page.request.post("/api/line/webhook", {
        headers: {
          "Content-Type": "application/json",
          "x-line-signature": signature,
        },
        data: webhookBody,
      })
    ).status(),
  ).toBe(200);
  const discovered = await (
    await page.request.get("/api/settings/line")
  ).json();
  expect(
    discovered.candidates.some(
      (candidate: { groupId: string }) => candidate.groupId === groupId,
    ),
  ).toBe(true);
  expect(
    (
      await page.request.post("/api/line/webhook", {
        headers: {
          "Content-Type": "application/json",
          "x-line-signature": "invalid",
        },
        data: webhookBody,
      })
    ).status(),
  ).toBe(401);
  const rotatedSecret = "fedcba9876543210fedcba9876543210";
  const origin = new URL(page.url()).origin;
  expect(
    (
      await page.request.put("/api/settings/line", {
        headers: { Origin: origin },
        data: { action: "credentials", channelSecret: rotatedSecret },
      })
    ).status(),
  ).toBe(200);
  expect(
    (await (await page.request.get("/api/settings/line")).json()).candidates,
  ).toHaveLength(0);
  expect(
    (
      await page.request.post("/api/line/webhook", {
        headers: {
          "Content-Type": "application/json",
          "x-line-signature": signature,
        },
        data: webhookBody,
      })
    ).status(),
  ).toBe(401);

  await page.reload();
  await page.getByRole("tab", { name: "ตั้งค่า LINE", exact: true }).click();
  await expect(token).toHaveValue("");
  await expect(token).toHaveAttribute(
    "placeholder",
    "ตั้งค่าแล้ว — เว้นว่างเพื่อใช้ค่าเดิม",
  );
  await expect(secret).toHaveValue("");
  await page
    .getByRole("button", { name: "บันทึกข้อมูลเชื่อมต่อ", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "บันทึกข้อมูลเชื่อมต่อแล้ว" }),
  ).toContainText("บันทึกข้อมูลเชื่อมต่อแล้ว");
  const preserved = await (await page.request.get("/api/settings/line")).json();
  expect(preserved.hasAccessToken).toBe(true);
  expect(preserved.hasChannelSecret).toBe(true);
  expect(preserved.enabled).toBe(false);
  expect(preserved.stats.accepted).toBe(before.stats.accepted);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("account-line-settings.png"),
    fullPage: true,
  });
});

test("employee account hides LINE and employee API cannot read or change credentials", async ({
  page,
}) => {
  await login(page, "e2e-line-editor");
  await expect(
    page.getByRole("tab", { name: "บัญชีและรหัสผ่าน", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "ธนาคารผู้จำหน่าย", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "ตั้งค่า LINE", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "พนักงาน", exact: true }),
  ).toHaveCount(0);
  expect((await page.request.get("/api/settings/line")).status()).toBe(403);
  const response = await page.request.put("/api/settings/line", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      action: "credentials",
      accessToken: syntheticToken,
      channelSecret: syntheticSecret,
      appBaseUrl: "https://payments-e2e.example",
    },
  });
  expect(response.status()).toBe(403);
});
