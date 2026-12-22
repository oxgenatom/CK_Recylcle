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
const draft = {
  supplierId: "101",
  buyer: "test",
  date: "2026-12-23",
  reference: "FORGED",
  notes: "",
  warehouse: "",
  po: "",
  vatMode: "none",
  discount: "0",
  items: [{ productId: "201", quantity: "1", price: "8.50" }],
};
test("prefix settings preview, persist and apply to new bills while old references and the daily counter remain intact", async ({
  page,
}, info) => {
  await login(page.request);
  const initial = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  try {
    const oldResponse = await page.request.post("/api/receipts", {
      headers: { Origin: origin },
      data: draft,
    });
    expect(oldResponse.ok()).toBeTruthy();
    const old = await oldResponse.json();
    expect(old.body.reference).toMatch(/^CK-20261223-\d+$/);
    await page.goto("/settings/receipts");
    const field = page.getByLabel("คำนำหน้าเลขเอกสาร", { exact: true });
    await expect(field).toHaveValue("CK");
    await field.fill("ME");
    await expect(page.locator(".receipt-preview")).toContainText(
      /เลขที่เอกสาร: ME-\d{8}-01/,
    );
    await page
      .getByRole("button", { name: "บันทึกการตั้งค่า", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      "บันทึกการตั้งค่าบิลแล้ว",
    );
    await page.reload();
    await expect(field).toHaveValue("ME");
    await page.screenshot({
      path: info.outputPath("prefix-setting.png"),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    const response = await page.request.post("/api/receipts", {
      headers: { Origin: origin },
      data: draft,
    });
    expect(response.ok()).toBeTruthy();
    const next = await response.json();
    expect(next.body.reference).toBe(
      "ME-20261223-" +
        String(Number(old.body.reference.split("-").at(-1)) + 1).padStart(
          2,
          "0",
        ),
    );
    await page.goto("/receipts/" + old.id + "/view");
    await expect(page.locator(".receipt80")).toContainText(old.body.reference);
    const save = page.getByRole("button", {
      name: "บันทึกรูปภาพ",
      exact: true,
    });
    await expect(save).toBeEnabled();
    const download = page.waitForEvent("download");
    await save.click();
    expect((await download).suggestedFilename()).toBe(
      old.body.reference + ".png",
    );
    const updated = await page.request.put("/api/receipts/" + old.id, {
      headers: { Origin: origin },
      data: { draft: { ...draft, reference: "ME-FAKE" }, version: old.version },
    });
    expect(updated.ok()).toBeTruthy();
    expect((await updated.json()).body.reference).toBe(old.body.reference);
    await page.goto("/receipts/" + next.id + "/view");
    await expect(page.locator(".receipt80")).toContainText(next.body.reference);
    await expect(save).toBeEnabled();
    const newDownload = page.waitForEvent("download");
    await save.click();
    expect((await newDownload).suggestedFilename()).toBe(
      next.body.reference + ".png",
    );
  } finally {
    const current = await (
      await page.request.get("/api/settings/receipts")
    ).json();
    expect(
      (
        await page.request.put("/api/settings/receipts", {
          headers: { Origin: origin },
          data: { settings: initial.settings, version: current.version },
        })
      ).ok(),
    ).toBeTruthy();
  }
});
test("prefix input rejects invalid values without breaking the preview and is read-only for editors", async ({
  page,
}) => {
  await login(page.request);
  await page.goto("/settings/receipts");
  const field = page.getByLabel("คำนำหน้าเลขเอกสาร", { exact: true });
  await field.fill("");
  await expect(page.locator(".receipt-preview")).toBeVisible();
  expect(
    await field.evaluate((el: HTMLInputElement) => el.checkValidity()),
  ).toBe(false);
  await field.fill("ME/TEST");
  expect(
    await field.evaluate((el: HTMLInputElement) => el.checkValidity()),
  ).toBe(false);
  const initial = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  expect(
    (
      await page.request.put("/api/settings/receipts", {
        headers: { Origin: origin },
        data: {
          settings: { ...initial.settings, referencePrefix: "../BAD" },
          version: initial.version,
        },
      })
    ).status(),
  ).toBe(400);
  await field.fill("ME-01");
  expect(
    await field.evaluate((el: HTMLInputElement) => el.checkValidity()),
  ).toBe(true);
  await page.reload();
  await login(page.request, "mock-editor");
  await page.reload();
  await expect(field).toBeDisabled();
});
