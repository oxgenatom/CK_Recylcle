import { test, expect, type APIRequestContext } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
const origin = "http://127.0.0.1:" + (process.env.CK_PORT || "3000");
const artifactPath = (name: string) =>
  join(process.env.CK_RECEIPT_ARTIFACTS || test.info().outputDir, name);

test("company import previews before applying, preserves other settings, and saves only after review", async ({
  page,
}) => {
  await login(page.request);
  const original = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  try {
    await page.goto("/settings/receipts");
    const companyName = page.getByLabel("ชื่อบริษัท / ชื่อร้าน");
    await expect(companyName).toHaveValue(original.settings.companyName);
    await page.getByLabel("ข้อความท้ายบิล").fill("ข้อความท้ายบิลที่กำหนดเอง");
    await page
      .getByRole("button", {
        name: "ดึงข้อมูลบริษัทจาก FlowAccount",
        exact: true,
      })
      .click();
    const preview = page.getByLabel("ข้อมูลบริษัทที่ดึงมา", { exact: true });
    await expect(preview).toContainText("บริษัท รีไซเคิลตัวอย่าง จำกัด");
    await expect(preview).toContainText("ข้อมูลจำลองสำหรับทดสอบ");
    await mkdir(process.env.CK_RECEIPT_ARTIFACTS || test.info().outputDir, {
      recursive: true,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: artifactPath(`company-import-${test.info().project.name}.png`),
      fullPage: true,
    });
    await expect(companyName).toHaveValue(original.settings.companyName);
    expect(
      (await (await page.request.get("/api/settings/receipts")).json()).version,
    ).toBe(original.version);
    await page
      .getByRole("button", { name: "ใช้ข้อมูลนี้กับหัวบิล", exact: true })
      .click();
    await expect(companyName).toHaveValue("บริษัท รีไซเคิลตัวอย่าง จำกัด");
    await expect(page.getByLabel("ข้อความเพิ่มเติมบนหัวบิล")).toHaveValue(
      /0100000000000/,
    );
    await expect(page.getByLabel("ข้อความท้ายบิล")).toHaveValue(
      "ข้อความท้ายบิลที่กำหนดเอง",
    );
    await expect(page.getByLabel("ข้อความหัวข้ออ้างอิง")).toHaveValue(
      original.settings.referenceLabel,
    );
    await expect(page.locator(".receipt-preview")).toContainText(
      "โทร. 02-123-4567",
    );
    await page
      .getByLabel("ข้อความเพิ่มเติมบนหัวบิล")
      .fill("ที่อยู่ปรับเองหลังดึงข้อมูล");
    await page
      .getByRole("button", { name: "บันทึกการตั้งค่า", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      "บันทึกการตั้งค่าบิลแล้ว",
    );
    await page.reload();
    await expect(companyName).toHaveValue("บริษัท รีไซเคิลตัวอย่าง จำกัด");
    await expect(page.getByLabel("ข้อความเพิ่มเติมบนหัวบิล")).toHaveValue(
      "ที่อยู่ปรับเองหลังดึงข้อมูล",
    );
  } finally {
    const current = await (
      await page.request.get("/api/settings/receipts")
    ).json();
    await put(page.request, {
      settings: original.settings,
      version: current.version,
    });
  }
});

test("company import errors retain typed fields and the import endpoint checks permission and origin", async ({
  page,
}) => {
  expect(
    (
      await page.request.post("/api/settings/receipts/company", {
        data: {},
        headers: { Origin: origin },
      })
    ).status(),
  ).toBe(401);
  await login(page.request, "mock-editor");
  expect(
    (
      await page.request.post("/api/settings/receipts/company", {
        data: {},
        headers: { Origin: origin },
      })
    ).status(),
  ).toBe(403);
  await login(page.request);
  expect(
    (
      await page.request.post("/api/settings/receipts/company", {
        data: {},
        headers: { Origin: "https://attacker.invalid" },
      })
    ).status(),
  ).toBe(403);
  await page.goto("/settings/receipts");
  await page.getByLabel("ชื่อบริษัท / ชื่อร้าน").fill("ข้อมูลที่ยังไม่บันทึก");
  await page.route("**/api/settings/receipts/company", (route) =>
    route.fulfill({ status: 502, json: { error: "ดึงข้อมูลบริษัทไม่สำเร็จ" } }),
  );
  await page
    .getByRole("button", {
      name: "ดึงข้อมูลบริษัทจาก FlowAccount",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "ดึงข้อมูลบริษัทไม่สำเร็จ" }),
  ).toHaveText("ดึงข้อมูลบริษัทไม่สำเร็จ");
  await expect(page.getByLabel("ชื่อบริษัท / ชื่อร้าน")).toHaveValue(
    "ข้อมูลที่ยังไม่บันทึก",
  );
  await expect(
    page.getByRole("button", {
      name: "ดึงข้อมูลบริษัทจาก FlowAccount",
      exact: true,
    }),
  ).toBeEnabled();
  await page.unroute("**/api/settings/receipts/company");
  await page
    .getByRole("button", {
      name: "ดึงข้อมูลบริษัทจาก FlowAccount",
      exact: true,
    })
    .click();
  await expect(
    page.getByLabel("ข้อมูลบริษัทที่ดึงมา", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "ปิดข้อมูลที่ดึงมา", exact: true })
    .click();
  await expect(page.getByLabel("ชื่อบริษัท / ชื่อร้าน")).toHaveValue(
    "ข้อมูลที่ยังไม่บันทึก",
  );
});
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
async function put(
  request: APIRequestContext,
  data: unknown,
  requestOrigin = origin,
) {
  return request.put("/api/settings/receipts", {
    data,
    headers: { Origin: requestOrigin },
  });
}

test("admin designs, previews and persists company bill settings on all screen sizes", async ({
  page,
}) => {
  await login(page.request);
  const original = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  try {
    await page.goto("/settings/receipts");
    await expect(
      page.getByRole("heading", { name: "ออกแบบบิลของคุณ" }),
    ).toBeVisible();
    await expect(page.getByLabel("ชื่อบริษัท / ชื่อร้าน")).toBeEnabled();
    await page
      .getByLabel("ชื่อบริษัท / ชื่อร้าน")
      .fill("บริษัท เอ็มอี รีไซเคิล จำกัด");
    await page
      .getByLabel("ข้อความเพิ่มเติมบนหัวบิล")
      .fill("99 ถนนตัวอย่าง กรุงเทพฯ 10100\nโทร. 02-123-4567");
    await page.getByLabel("ข้อความหัวข้ออ้างอิง").fill("เลขที่ใบรับสินค้า");
    await page
      .getByLabel("ข้อความท้ายบิล")
      .fill("ขอบคุณที่ร่วมดูแลสิ่งแวดล้อม\nเปิดทุกวัน 08:00–17:00 น.");
    const sheet = page.locator(".receipt-preview");
    await expect(sheet).toContainText("บริษัท เอ็มอี รีไซเคิล จำกัด");
    await expect(sheet).toContainText("ขอบคุณที่ร่วมดูแลสิ่งแวดล้อม");
    await expect(sheet).toContainText("เอกสารพิมพ์จาก Me Recycle");
    await expect(sheet).toContainText("ผู้ทำรายการ:");
    await expect(sheet).toContainText("เลขที่ใบรับสินค้า: CK-");
    await mkdir(process.env.CK_RECEIPT_ARTIFACTS || test.info().outputDir, {
      recursive: true,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: artifactPath(`settings-80-${test.info().project.name}.png`),
      fullPage: true,
    });
    await page.getByLabel("ขนาดกระดาษ", { exact: true }).selectOption("58");
    await page
      .getByLabel("ขนาดตัวอักษร", { exact: true })
      .selectOption("large");
    await page.getByLabel("แสดงบัญชีธนาคารลูกค้า").uncheck();
    await expect(page.getByLabel("แสดงที่อยู่ผู้จำหน่ายบนบิล")).toBeChecked();
    await expect(sheet).toContainText("99 ถนนตัวอย่าง เขตตัวอย่าง กรุงเทพฯ");
    await page.getByLabel("แสดงที่อยู่ผู้จำหน่ายบนบิล").uncheck();
    await expect(sheet).not.toContainText("99 ถนนตัวอย่าง เขตตัวอย่าง กรุงเทพฯ");
    await expect(sheet).toContainText("โทร. 02-123-4567");
    await page.getByLabel("แสดงช่องลงชื่อผู้รับสินค้า").uncheck();
    await expect(sheet).not.toContainText("เลขที่บัญชี");
    await expect(sheet).not.toContainText("ผู้รับสินค้า");
    await page
      .getByRole("button", { name: "บันทึกการตั้งค่า", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      "บันทึกการตั้งค่าบิลแล้ว",
    );
    await page.reload();
    await expect(page.getByLabel("แสดงที่อยู่ผู้จำหน่ายบนบิล")).not.toBeChecked();
    await expect(sheet).not.toContainText("99 ถนนตัวอย่าง เขตตัวอย่าง กรุงเทพฯ");
    await expect(page.getByLabel("ชื่อบริษัท / ชื่อร้าน")).toHaveValue(
      "บริษัท เอ็มอี รีไซเคิล จำกัด",
    );
    await expect(page.getByLabel("ขนาดกระดาษ", { exact: true })).toHaveValue(
      "58",
    );
    await expect(sheet).toHaveCSS("font-size", "14px");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBeTruthy();
    await mkdir(process.env.CK_RECEIPT_ARTIFACTS || test.info().outputDir, {
      recursive: true,
    });
    await page.screenshot({
      path: artifactPath(`settings-58-${test.info().project.name}.png`),
      fullPage: true,
    });
    await page.emulateMedia({ media: "print" });
    await expect(sheet).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "ออกแบบบิลของคุณ" }),
    ).toBeHidden();
    const pdf = await page.pdf({
      path: artifactPath(`sample-${test.info().project.name}.pdf`),
      format: "A4",
    });
    expect(pdf.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBe(1);
  } finally {
    // Cleanup must not hide the failing action when the test has already timed out.
    try {
      const current = await (
        await page.request.get("/api/settings/receipts", { timeout: 5000 })
      ).json();
      await put(page.request, {
        settings: original.settings,
        version: current.version,
      });
    } catch {
      /* The next isolated mock-server run starts with clean settings. */
    }
  }
});

test("saved bill prints the operator and customer phone, with no internal header or extra blank pages", async ({
  page,
}) => {
  await login(page.request);
  const draft = {
    supplierId: "102",
    buyer: "test",
    customerPhone: "",
    date: "2026-12-22",
    reference: "",
    notes: "",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    items: [{ productId: "201", quantity: "10", price: "4" }],
  };
  const response = await page.request.post("/api/receipts", {
    data: draft,
    headers: { Origin: origin },
  });
  expect(response.ok()).toBeTruthy();
  const saved = await response.json();
  await page.goto("/");
  await page
    .locator(".receipt-list .receipt")
    .filter({ hasText: saved.body.reference })
    .first()
    .click();
  await expect(page.getByLabel("ผู้ทำรายการ", { exact: true })).toHaveValue(
    "ทิพสุคนธ์ สิงคะกุล",
  );
  await expect(
    page.getByLabel("เบอร์โทรศัพท์ลูกค้า", { exact: true }),
  ).toHaveValue("");
  const sheet = page.locator(".receipt80");
  await expect(sheet).toContainText("เบอร์โทรศัพท์ลูกค้า: -");
  await expect(sheet).not.toContainText("Sandbox");
  await expect(sheet).not.toContainText(saved.id.slice(0, 8));
  await page
    .getByLabel("เบอร์โทรศัพท์ลูกค้า", { exact: true })
    .fill("081-555-1234");
  await expect(
    page.getByRole("button", { name: "พิมพ์กระดาษ 80 มม.", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "เก็บร่าง", exact: true }).click();
  await expect(sheet).toContainText("เบอร์โทรศัพท์ลูกค้า: 081-555-1234");
  await page.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  await expect(page.locator(".workspace-sidebar")).toBeHidden();
  await mkdir(process.env.CK_RECEIPT_ARTIFACTS || test.info().outputDir, {
    recursive: true,
  });
  const pdf = await page.pdf({
    path: artifactPath(`receipt-${test.info().project.name}.pdf`),
    format: "A4",
  });
  expect(pdf.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBe(1);
  await sheet.screenshot({
    path: artifactPath(`receipt-${test.info().project.name}.png`),
  });
});

test("settings API enforces login, admin permissions, origin, schema and stale versions", async ({
  page,
}) => {
  expect((await page.request.get("/api/settings/receipts")).status()).toBe(401);
  await login(page.request, "mock-editor");
  const original = await (
    await page.request.get("/api/settings/receipts")
  ).json();
  expect(original.canEdit).toBe(false);
  expect(
    (
      await put(page.request, {
        settings: original.settings,
        version: original.version,
      })
    ).status(),
  ).toBe(403);
  await page.goto("/settings/receipts");
  await expect(page.getByLabel("ชื่อบริษัท / ชื่อร้าน")).toBeDisabled();
  await login(page.request);
  expect(
    (
      await put(
        page.request,
        { settings: original.settings, version: original.version },
        "https://attacker.invalid",
      )
    ).status(),
  ).toBe(403);
  expect(
    (
      await put(page.request, {
        settings: { ...original.settings, companyName: "" },
        version: original.version,
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await put(page.request, {
        settings: original.settings,
        version: original.version + 999,
      })
    ).status(),
  ).toBe(409);
});
