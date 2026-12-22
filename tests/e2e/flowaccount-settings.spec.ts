import { test, expect } from "@playwright/test";

test("admin configures FlowAccount from Settings with isolated environments and companies", async ({
  page,
  context,
  browser,
  baseURL,
}, testInfo) => {
  const suffix =
    Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  await page.goto("/register");
  await page
    .getByLabel("ชื่อ Tenant / กลุ่มบริษัท")
    .fill("Flow settings " + suffix);
  await page.getByLabel("ชื่อบริษัทแรก").fill("บริษัททดสอบ " + suffix);
  await page.getByLabel("ชื่อผู้สมัคร").fill("Flow Admin");
  await page
    .getByLabel("ชื่อผู้ใช้ (a-z, 0-9, จุด หรือขีด)")
    .fill("flow-" + suffix);
  await page
    .getByLabel("รหัสผ่านอย่างน้อย 12 ตัวอักษร")
    .fill("Synthetic-Flow-Settings-2026!");
  await page.getByRole("button", { name: "สมัครและสร้างบริษัท" }).click();
  await expect(
    page.getByRole("heading", { name: "บริษัทและสมาชิก", exact: true }),
  ).toBeVisible();
  await page.goto("/account");
  await page
    .getByRole("tab", { name: "ตั้งค่า FlowAccount", exact: true })
    .click();
  await expect(
    page.getByText("ยังไม่ได้ตั้งค่าข้อมูล API", { exact: true }),
  ).toBeVisible();
  const company = await page
    .getByLabel("บริษัทที่กำลังใช้งาน", { exact: true })
    .inputValue();
  await page
    .getByLabel("Client ID", { exact: true })
    .fill("synthetic-sandbox-client");
  await page
    .getByLabel("Client Secret", { exact: true })
    .fill("synthetic-sandbox-secret");
  await expect(
    page.getByLabel("Client Secret", { exact: true }),
  ).toHaveAttribute("type", "password");
  await page
    .getByRole("button", {
      name: "บันทึกการเชื่อมต่อ FlowAccount",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("บันทึกการเชื่อมต่อ FlowAccount แล้ว", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Client ID", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Client Secret", { exact: true })).toHaveValue(
    "",
  );
  await page.reload();
  await page
    .getByRole("tab", { name: "ตั้งค่า FlowAccount", exact: true })
    .click();
  await expect(
    page.getByText("บันทึกข้อมูล API สำหรับบริษัทนี้แล้ว", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Client Secret", { exact: true })).toHaveValue(
    "",
  );
  const status = await page.evaluate(() =>
    fetch("/api/settings/flowaccount").then((r) => r.json()),
  );
  expect(JSON.stringify(status)).not.toContain("synthetic-");
  expect(status.connections.sandbox.source).toBe("database");
  await page
    .getByRole("combobox", { name: "สภาพแวดล้อม FlowAccount", exact: true })
    .selectOption("production");
  await expect(
    page.getByText("ยังไม่ได้ตั้งค่าข้อมูล API", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Client ID", { exact: true })
    .fill("synthetic-production-client");
  await page
    .getByLabel("Client Secret", { exact: true })
    .fill("synthetic-production-secret");
  await page
    .getByRole("button", {
      name: "บันทึกการเชื่อมต่อ FlowAccount",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("บันทึกการเชื่อมต่อ FlowAccount แล้ว", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("ระบบกำลังใช้งาน Production", {exact:false})).toBeVisible();
  await page.getByRole("combobox",{name:"สภาพแวดล้อม FlowAccount",exact:true}).selectOption("sandbox");
  await page.getByRole("button",{name:"บันทึกการเชื่อมต่อ FlowAccount",exact:true}).click();
  await expect(page.getByText("ระบบกำลังใช้งาน Sandbox",{exact:false})).toBeVisible();
  await page.reload();
  await page.getByRole("tab",{name:"ตั้งค่า FlowAccount",exact:true}).click();
  await expect(page.getByRole("combobox",{name:"สภาพแวดล้อม FlowAccount",exact:true})).toHaveValue("sandbox");
  await page.screenshot({
    path: `.local/flowaccount-settings-${testInfo.project.name}.png`,
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 1,
    ),
  ).toBe(false);
  const payload = {
    environment: "sandbox",
    clientId: "replacement",
    clientSecret: "replacement",
    allowSubmission: false,
  };
  const noScope = await context.request.put("/api/settings/flowaccount", {
    data: payload,
    headers: { Origin: baseURL! },
  });
  expect(noScope.status()).toBe(409);
  const forged = await context.request.put("/api/settings/flowaccount", {
    data: { ...payload, companyId: "other-company" },
    headers: { Origin: baseURL!, "x-ck-company": company },
  });
  expect(forged.status()).toBe(400);
  const csrf = await context.request.put("/api/settings/flowaccount", {
    data: payload,
    headers: { Origin: "https://example.invalid", "x-ck-company": company },
  });
  expect(csrf.status()).toBe(403);
  const denied = await context.request.get("/api/settings/flowaccount", {
    headers: { "x-ck-company": "other-company" },
  });
  expect(denied.status()).toBe(403);
  const newCompany = await context.request.post("/api/tenancy", {
    data: {
      action: "createCompany",
      tenantId: (await (await context.request.get("/api/tenancy")).json())
        .companies[0].tenant_id,
      code: "FLOWSECOND",
      name: "บริษัทที่สอง",
    },
    headers: { Origin: baseURL! },
  });
  expect(newCompany.ok()).toBe(true);
  const second = (await newCompany.json()).companyId;
  const isolated = await context.request.get("/api/settings/flowaccount", {
    headers: { "x-ck-company": second },
  });
  expect((await isolated.json()).connections.sandbox.source).toBe("none");
  const dashboard = await (await context.request.get("/api/tenancy")).json();
  const viewer = await browser.newContext({ baseURL });
  try {
    const viewerPage = await viewer.newPage();
    await viewerPage.goto("/register");
    await viewerPage
      .getByLabel("ชื่อ Tenant / กลุ่มบริษัท")
      .fill("Viewer " + suffix);
    await viewerPage
      .getByLabel("ชื่อบริษัทแรก")
      .fill("Viewer Company " + suffix);
    await viewerPage.getByLabel("ชื่อผู้สมัคร").fill("Viewer");
    await viewerPage
      .getByLabel("ชื่อผู้ใช้ (a-z, 0-9, จุด หรือขีด)")
      .fill("viewer-" + suffix);
    await viewerPage
      .getByLabel("รหัสผ่านอย่างน้อย 12 ตัวอักษร")
      .fill("Synthetic-Flow-Settings-2026!");
    await viewerPage
      .getByRole("button", { name: "สมัครและสร้างบริษัท" })
      .click();
    await expect(
      viewerPage.getByRole("heading", { name: "บริษัทและสมาชิก", exact: true }),
    ).toBeVisible();
    const invitation = await context.request.post("/api/tenancy", {
      data: {
        action: "invite",
        tenantId: dashboard.companies[0].tenant_id,
        companyId: company,
        username: "viewer-" + suffix,
        role: "viewer",
      },
      headers: { Origin: baseURL! },
    });
    expect(invitation.ok()).toBe(true);
    await viewerPage.goto((await invitation.json()).inviteUrl);
    await viewerPage
      .getByRole("button", { name: "ยอมรับคำเชิญ", exact: true })
      .click();
    await expect(
      viewerPage.getByLabel("บริษัทที่กำลังใช้งาน", { exact: true }),
    ).toHaveValue(company);
    const viewerRead = await viewer.request.get("/api/settings/flowaccount", {
      headers: { "x-ck-company": company },
    });
    expect(viewerRead.status()).toBe(403);
    const viewerWrite = await viewer.request.put("/api/settings/flowaccount", {
      data: payload,
      headers: { Origin: baseURL!, "x-ck-company": company },
    });
    expect(viewerWrite.status()).toBe(403);
    await viewerPage.goto("/account");
    await expect(
      viewerPage.getByRole("tab", { name: "บัญชีและรหัสผ่าน", exact: true }),
    ).toBeVisible();
    await expect(
      viewerPage.getByRole("tab", { name: "ตั้งค่า FlowAccount", exact: true }),
    ).toHaveCount(0);
  } finally {
    await viewer.close();
  }
});
