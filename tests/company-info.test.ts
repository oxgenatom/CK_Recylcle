import test from "node:test";
import assert from "node:assert/strict";
import {
  companyHeader,
  mockCompanyInfo,
} from "../lib/flowaccount/company-info";
import {
  CompanyInfoTransport,
  CatalogTransport,
  SandboxTransport,
} from "../lib/flowaccount/transport";
import { PRODUCTION_BASE, SANDBOX_BASE } from "../lib/flowaccount/config";

test("company ID is optional display metadata and supports opaque IDs without affecting company access", () => {
  for (const [input, expected] of [
    [undefined, null],
    [null, null],
    [0, 0],
    ["123", "123"],
    ["flow-company-opaque-id", "flow-company-opaque-id"],
    [{ unsupported: true }, null],
  ] as const) {
    assert.equal(
      companyHeader({
        status: true,
        data: { companyId: input, compnayName: "บริษัทตัวอย่าง" },
      }).companyId,
      expected,
    );
  }
});

test("company header maps FlowAccount's documented name field and preserves leading zeroes", () => {
  const result = companyHeader({
    ...mockCompanyInfo,
    data: {
      ...mockCompanyInfo.data,
      companyMobile: "0812345678",
      companyWebsite: "example.test",
      ignoredSecret: "never return",
    },
  });
  assert.equal(result.companyName, mockCompanyInfo.data.compnayName);
  assert.equal(
    result.headerText,
    "99 ถนนตัวอย่าง กรุงเทพฯ 10100\nสำนักงานใหญ่ · รหัสสาขา 00000\nเลขประจำตัวผู้เสียภาษี: 0100000000000\nโทร. 02-123-4567\nมือถือ: 0812345678\nเว็บไซต์: example.test",
  );
  assert.equal(result.companyId, 10001);
  assert.ok(!JSON.stringify(result).includes("never return"));
});

test("missing fields stay absent, English names work, duplicated postal codes and phone numbers are omitted", () => {
  assert.deepEqual(
    companyHeader({
      status: true,
      data: {
        companyId: 2,
        compnayName: "",
        companyNameEn: "Example Ltd",
        companyAddressEn: "Bangkok 10100",
        companyZipCode: "10100",
        companyPhone: "02-123-4567",
        companyMobile: "021234567",
        companyBranch: "สาขา 00001",
        companyBranchCode: "00001",
      },
    }),
    {
      companyId: 2,
      companyName: "Example Ltd",
      headerText: "Bangkok 10100\nสาขา 00001\nโทร. 02-123-4567",
    },
  );
  assert.deepEqual(
    companyHeader({
      status: true,
      data: {
        companyId: 3,
        companyName: "บริษัทตัวอย่าง",
        companyAddress: null,
      },
    }),
    { companyId: 3, companyName: "บริษัทตัวอย่าง", headerText: "" },
  );
  assert.match(
    companyHeader({
      status: true,
      data: {
        companyId: 4,
        compnayName: "บริษัทตัวอย่าง",
        companyMobile: "0812345678",
      },
    }).headerText,
    /มือถือ: 0812345678/,
  );
});

test("failed or incomplete company responses cannot replace a saved bill header", () => {
  for (const raw of [
    null,
    { status: false, data: mockCompanyInfo.data },
    { status: true, data: {} },
    { status: true, data: { companyId: 1, compnayName: " " } },
    {
      status: true,
      data: { ...mockCompanyInfo.data, companyAddress: "x".repeat(1100) },
    },
    {
      status: true,
      data: { ...mockCompanyInfo.data, compnayName: "x".repeat(151) },
    },
  ])
    assert.throws(() => companyHeader(raw));
});

test("company transport permits only the exact company read endpoint and cannot create documents", async () => {
  for (const baseUrl of [SANDBOX_BASE, PRODUCTION_BASE]) {
    const calls: { url: string; method: string }[] = [];
    const s = new CompanyInfoTransport({
      baseUrl,
      clientId: "fixture",
      clientSecret: "fixture",
      fetcher: async (url, init) => {
        calls.push({ url: String(url), method: init?.method || "GET" });
        assert.equal(init?.redirect, "error");
        assert.equal(init?.cache, "no-store");
        if (String(url).endsWith("/token"))
          return Response.json({
            access_token: "fixture-token",
            token_type: "Bearer",
            expires_in: 3600,
          });
        assert.equal(
          (init?.headers as Record<string, string>).Authorization,
          "Bearer fixture-token",
        );
        return Response.json(mockCompanyInfo);
      },
    });
    for (const path of [
      "/purchases/1",
      "/contacts?currentPage=1&pageSize=100",
      "/company/info?other=1",
      "/company/info/",
      "/company/info#fragment",
      "/company/../purchases",
      "https://example.test/company/info",
    ])
      await assert.rejects(s.get(path), /company_info_path_invalid/);
    await assert.rejects(s.purchase({}, "fixture-token"), /catalog_read_only/);
    assert.equal(calls.length, 0);
    assert.deepEqual(await s.get("/company/info"), mockCompanyInfo);
    await s.get("/company/info");
    assert.deepEqual(calls, [
      { url: baseUrl + "/token", method: "POST" },
      { url: baseUrl + "/company/info", method: "GET" },
      { url: baseUrl + "/company/info", method: "GET" },
    ]);
  }
});

test("company failures never fall back to mock data and existing transport scopes stay unchanged", async () => {
  for (const status of [401, 429, 500]) {
    const options = {
      baseUrl: SANDBOX_BASE,
      clientId: "fixture",
      clientSecret: "fixture",
      fetcher: async (url: string | URL | Request) =>
        String(url).endsWith("/token")
          ? Response.json({
              access_token: "fixture",
              token_type: "Bearer",
              expires_in: 3600,
            })
          : new Response("sensitive upstream body", { status }),
    };
    const company = new CompanyInfoTransport(options);
    await assert.rejects(
      company.get("/company/info"),
      new RegExp("sandbox_read_http_" + status),
    );
    await assert.rejects(
      new CatalogTransport(options).get("/company/info"),
      /catalog_path_invalid/,
    );
    await assert.rejects(
      new SandboxTransport(options).get("/company/info"),
      /sandbox_path_invalid/,
    );
  }
});
