import { test, expect, type APIRequestContext } from "@playwright/test";
import sharp from "sharp";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
test.use({ hasTouch: true, isMobile: true });
async function createReceipt(request: APIRequestContext) {
  const csrf = await (await request.get("/api/auth/csrf")).json();
  await request.post("/api/auth/callback/credentials", {
    form: {
      csrfToken: csrf.csrfToken,
      user: "mock-user",
      callbackUrl: origin,
      json: "true",
    },
  });
  const response = await request.post("/api/receipts", {
    headers: { Origin: origin },
    data: {
      supplierId: "101",
      buyer: "test",
      date: "2026-12-22",
      reference: "",
      notes: "ทดสอบบันทึกรูปบนมือถือ",
      warehouse: "",
      po: "",
      vatMode: "none",
      discount: "0",
      items: [{ productId: "201", quantity: "1", price: "8.50" }],
    },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}
test("touch save opens the native menu directly with a real PNG and fresh activation, without preview or download", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    (window as any).__shares = [];
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => true,
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => {
        (window as any).__shares.push({
          name: data.files![0].name,
          type: data.files![0].type,
          active: navigator.userActivation.isActive,
        });
        const reader = new FileReader();
        reader.onload = () => {
          (window as any).__savedPng = reader.result;
        };
        reader.readAsDataURL(data.files![0]);
      },
    });
  });
  const receipt = await createReceipt(page.request);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/receipts/" + receipt.id + "/view");
  const url = page.url();
  const save = page.getByRole("button", { name: "บันทึกรูปภาพ", exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  const dialog = page.getByRole("dialog", { name: "รูปภาพใบรับสินค้า" });
  await expect(dialog).toBeHidden();
  await page.waitForFunction(() => Boolean((window as any).__savedPng));
  const src = await page.evaluate(() => (window as any).__savedPng as string);
  expect(src).toMatch(/^data:image\/png;base64,/);
  const bytes = Buffer.from(src!.split(",")[1], "base64");
  const meta = await sharp(bytes).metadata();
  expect(meta.width).toBeGreaterThan(600);
  expect(meta.height).toBeGreaterThan(600);
  // A white-only Safari canvas would still be a valid PNG: require actual ink.
  const pixels = await sharp(bytes).stats();
  expect(pixels.channels[0].min).toBeLessThan(80);
  expect(pixels.channels[0].mean).toBeLessThan(252);
  expect(page.url()).toBe(url);
  expect(downloads).toBe(0);
  await page.screenshot({ path: info.outputPath("mobile-direct-save.png") });
  expect(await page.evaluate(() => (window as any).__shares)).toEqual([
    { name: receipt.body.reference + ".png", type: "image/png", active: true },
  ]);
  expect(downloads).toBe(0);
  await expect(dialog).toBeHidden();
});
test("touch browser without file sharing still displays the image and only downloads after the explicit file action", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => false,
    }),
  );
  const receipt = await createReceipt(page.request);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/receipts/" + receipt.id + "/view");
  const save = page.getByRole("button", { name: "บันทึกรูปภาพ", exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  const dialog = page.getByRole("dialog", { name: "รูปภาพใบรับสินค้า" });
  await expect(dialog.locator("img")).toBeVisible();
  await expect(dialog).toContainText("Safari หรือ Chrome");
  expect(downloads).toBe(0);
  await expect(
    dialog.getByRole("button", { name: "เปิดเมนูบันทึก / แชร์", exact: true }),
  ).toHaveCount(0);
  const promise = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "ดาวน์โหลดไฟล์ PNG", exact: true })
    .click();
  expect((await promise).suggestedFilename()).toBe(
    receipt.body.reference + ".png",
  );
});

test("canceling the mobile save menu unlocks actions without downloading or opening another dialog", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__saveCalls = 0;
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => true,
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: () => {
        (window as any).__saveCalls++;
        return new Promise((_, reject) => {
          (window as any).__cancelSave = () =>
            reject(new DOMException("Canceled", "AbortError"));
        });
      },
    });
  });
  const receipt = await createReceipt(page.request);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/receipts/" + receipt.id + "/view");
  const url = page.url();
  const group = page.getByRole("group", { name: "บันทึกและแชร์รูปบิล" });
  const save = group.locator("button").first();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toHaveText("กำลังเปิดเมนู…");
  await expect(save).toBeDisabled();
  await expect(group.locator("button").nth(1)).toBeDisabled();
  await save.evaluate((b: HTMLButtonElement) => b.click());
  expect(await page.evaluate(() => (window as any).__saveCalls)).toBe(1);
  await page.evaluate(() => (window as any).__cancelSave());
  await expect(save).toBeEnabled();
  await expect(save).toHaveText("บันทึกรูปภาพ");
  await expect(
    page.getByRole("dialog", { name: "รูปภาพใบรับสินค้า" }),
  ).toBeHidden();
  expect(downloads).toBe(0);
  expect(page.url()).toBe(url);
});

test("blocked native mobile saving shows a valid image and browser guidance without an automatic download", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => true,
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async () => {
        throw new DOMException("Blocked", "NotAllowedError");
      },
    });
  });
  const receipt = await createReceipt(page.request);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/receipts/" + receipt.id + "/view");
  const url = page.url();
  const save = page.getByRole("button", { name: "บันทึกรูปภาพ", exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  const dialog = page.getByRole("dialog", { name: "รูปภาพใบรับสินค้า" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Safari หรือ Chrome");
  const img = dialog.locator("img");
  await expect(img).toBeVisible();
  expect(await img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  expect(
    await img.evaluate((el: HTMLImageElement) => el.naturalWidth),
  ).toBeGreaterThan(600);
  expect(downloads).toBe(0);
  expect(page.url()).toBe(url);
  await page.screenshot({
    path: info.outputPath("mobile-save-blocked-fallback.png"),
  });
});
