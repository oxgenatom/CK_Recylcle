import { test, expect, type APIRequestContext } from "@playwright/test";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
async function login(request: APIRequestContext) {
  const csrf = await (await request.get("/api/auth/csrf")).json();
  await request.post("/api/auth/callback/credentials", {
    form: {
      csrfToken: csrf.csrfToken,
      user: "mock-user",
      callbackUrl: origin,
      json: "true",
    },
  });
}
async function createReceipt(request: APIRequestContext, count = 1) {
  const response = await request.post("/api/receipts", {
    headers: { Origin: origin },
    data: {
      supplierId: "101",
      buyer: "test",
      date: "2026-12-22",
      reference: "",
      notes: "ทดสอบรูปบิลภาษาไทย",
      warehouse: "",
      po: "",
      vatMode: "none",
      discount: "0",
      items: Array.from({ length: count }, () => ({
        productId: "201",
        quantity: "2",
        price: "8.50",
      })),
    },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test("downloads a complete Thai PNG bill with no menus, upload, extra print targets or horizontal overflow", async ({
  page,
}, info) => {
  await login(page.request);
  const receipt = await createReceipt(page.request, 18);
  let writes = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/") && r.method() !== "GET")
      writes++;
  });
  await page.goto(`/receipts/${receipt.id}/view`);
  const save = page.getByRole("button", { name: "บันทึกรูปภาพ", exact: true });
  await expect(save).toBeEnabled();
  const downloadPromise = page.waitForEvent("download");
  await save.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(receipt.body.reference + ".png");
  const file = info.outputPath("receipt.png");
  await download.saveAs(file);
  const bytes = await readFile(file);
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const meta = await sharp(bytes).metadata();
  expect(meta.width).toBeGreaterThan(600);
  expect(meta.height).toBeGreaterThan(2000);
  const bottom = await sharp(bytes)
    .extract({
      left: 0,
      top: meta.height! - 180,
      width: meta.width!,
      height: 180,
    })
    .stats();
  expect(bottom.channels[0].min).toBeLessThan(80);
  const corner = await sharp(bytes)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer();
  expect([...corner]).toEqual([255, 255, 255]);
  expect(writes).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await expect(page.locator(".receipt80")).toHaveCount(1);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".receipt80")).toBeVisible();
  await expect(save).toBeHidden();
  const pdf = await page.pdf({ format: "A4" });
  // This 18-row fixture spans two A4 pages; the image preparation adds none.
  expect(pdf.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBe(2);
});

test("shares a prepared PNG with fresh user activation and safely handles cancellation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: (data: ShareData) => !!data.files?.length,
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => {
        (window as any).shared = {
          name: data.files?.[0].name,
          type: data.files?.[0].type,
          size: data.files?.[0].size,
          active: navigator.userActivation.isActive,
        };
        if ((window as any).cancelShare)
          throw new DOMException("cancelled", "AbortError");
      },
    });
  });
  await login(page.request);
  const receipt = await createReceipt(page.request);
  await page.goto(`/receipts/${receipt.id}/view`);
  const share = page.getByRole("button", { name: "แชร์ / LINE", exact: true });
  await expect(share).toBeEnabled();
  await share.click();
  await expect
    .poll(() => page.evaluate(() => (window as any).shared?.name))
    .toBe(receipt.body.reference + ".png");
  const result = await page.evaluate(() => (window as any).shared);
  expect(result.type).toBe("image/png");
  expect(result.size).toBeGreaterThan(1000);
  expect(result.active).toBe(true);
  await page.evaluate(() => {
    (window as any).cancelShare = true;
  });
  await share.click();
  await expect(
    page.getByRole("dialog", { name: "รูปภาพใบรับสินค้า" }),
  ).toBeHidden();
  await expect(share).toBeEnabled();
});

test("unsupported file sharing shows the image and a working download fallback", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => false,
    }),
  );
  await login(page.request);
  const receipt = await createReceipt(page.request);
  await page.goto(`/receipts/${receipt.id}/view`);
  const share = page.getByRole("button", { name: "แชร์ / LINE", exact: true });
  await expect(share).toBeEnabled();
  await share.click();
  const dialog = page.getByRole("dialog", { name: "รูปภาพใบรับสินค้า" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("แนบส่งใน LINE");
  await expect(dialog.locator("img")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "ดาวน์โหลดไฟล์ PNG", exact: true })
    .click();
  expect((await downloadPromise).suggestedFilename()).toBe(
    receipt.body.reference + ".png",
  );
  await dialog.getByRole("button", { name: "ปิด", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("workspace exports only the saved version and disables image actions for unsaved edits", async ({
  page,
}) => {
  await login(page.request);
  const receipt = await createReceipt(page.request);
  await page.goto(`/?receipt=${receipt.id}`);
  await expect(
    page.getByRole("button", { name: "บันทึกรูปภาพ", exact: true }),
  ).toBeEnabled();
  await page
    .getByLabel("เบอร์โทรศัพท์ลูกค้า", { exact: true })
    .fill("0812345678");
  await expect(
    page.getByRole("button", { name: "บันทึกรูปภาพ", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "แชร์ / LINE", exact: true }),
  ).toBeDisabled();
});
