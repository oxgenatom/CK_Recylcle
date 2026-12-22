import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReceiptPrint from "../components/ReceiptPrint";
import {
  defaultReceiptPrintSettings,
  receiptPrintSettingsSchema,
} from "../lib/receipt-print-settings";
import {
  mapContacts,
  mockProducts,
  mockSuppliers,
} from "../lib/flowaccount/core";
import type { Receipt } from "../lib/model";

const receipt: Receipt = {
  id: "test-draft-id",
  version: 1,
  status: "draft",
  flow_number: null,
  flow_id: null,
  mode: "mock",
  created_by: "test",
  updated_by: "test",
  updated_at: "",
  body: {
    supplierId: "101",
    supplier: { ...mockSuppliers[0], phone: undefined },
    buyer: "ผู้ทำรายการทดสอบ",
    date: "2026-12-22",
    reference: "ME-20261222-01",
    notes: "",
    warehouse: "",
    po: "",
    vatMode: "none",
    discount: "0",
    catalogEnvironment: "sandbox",
    items: [
      {
        productId: "201",
        product: mockProducts[0],
        quantity: "1",
        price: "8.50",
      },
    ],
  },
  totals: {
    subtotal: "8.50",
    discount: "0",
    taxable: "8.50",
    vat: "0",
    total: "8.50",
    lines: ["8.50"],
  },
};

test("printed bill removes internal header, uses company reference and operator label, and handles missing phones", () => {
  const html = renderToStaticMarkup(createElement(ReceiptPrint, { receipt }));
  for (const hidden of [
    "test-draft",
    "Sandbox",
    "sandbox",
    "ผู้สั่งซื้อ",
    "CK Recycle",
    "ยังไม่ส่งเข้า FlowAccount",
  ])
    assert.ok(!html.includes(hidden));
  for (const shown of [
    "เลขที่เอกสาร: ME-20261222-01",
    "ผู้ทำรายการ: ผู้ทำรายการทดสอบ",
    "เบอร์โทรศัพท์ลูกค้า: -",
    "เอกสารพิมพ์จาก Me Recycle",
  ])
    assert.ok(html.includes(shown));
  const oldWithPhone = {
    ...receipt,
    body: {
      ...receipt.body,
      supplier: { ...receipt.body.supplier, phone: "0812345678" },
    },
  };
  assert.match(
    renderToStaticMarkup(
      createElement(ReceiptPrint, { receipt: oldWithPhone }),
    ),
    /เบอร์โทรศัพท์ลูกค้า: 0812345678/,
  );
  assert.match(
    renderToStaticMarkup(
      createElement(ReceiptPrint, {
        receipt: {
          ...oldWithPhone,
          body: { ...oldWithPhone.body, customerPhone: "" },
        },
      }),
    ),
    /เบอร์โทรศัพท์ลูกค้า: -/,
  );
});

test("custom text is escaped and multiline, optional footer sections and print dimensions use settings", () => {
  const settings = {
    ...defaultReceiptPrintSettings,
    companyName: "บริษัท <script> ตัวอย่าง",
    headerText: "ที่อยู่\nโทรศัพท์",
    footerText: "ขอบคุณ\nแล้วพบกันใหม่",
    showSignature: false,
    showBank: false,
    paperWidth: "58" as const,
    fontSize: "large" as const,
  };
  const html = renderToStaticMarkup(
    createElement(ReceiptPrint, { receipt, settings, preview: true }),
  );
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("ที่อยู่\nโทรศัพท์"));
  assert.ok(html.includes("ขอบคุณ\nแล้วพบกันใหม่"));
  assert.ok(!html.includes("ผู้รับสินค้า"));
  assert.ok(html.includes("--receipt-width:50mm"));
  assert.ok(html.includes("--receipt-font:14px"));
  const cancelled = { ...receipt, flow_document_status: "cancelled" as const };
  assert.match(
    renderToStaticMarkup(createElement(ReceiptPrint, { receipt: cancelled })),
    /เอกสารยกเลิก\/ลบแล้ว/,
  );
});

test("Thai Buddhist dates and the total label render consistently on bills, previews and images without changing stored dates", () => {
  const dated = { ...receipt, body: { ...receipt.body, date: "2026-12-11" } };
  const original = JSON.stringify(dated);
  for (const mode of [{}, { preview: true }, { image: true }]) {
    const html = renderToStaticMarkup(
      createElement(ReceiptPrint, {
        receipt: dated,
        settings: { ...defaultReceiptPrintSettings, dateFormat: "thai-long" },
        ...mode,
      }),
    );
    assert.ok(html.includes("วันที่: 11 ธันวาคม 2569"));
    assert.ok(html.includes("<dt>ยอดรวม</dt><dd>8.50</dd>"));
    assert.ok(!html.includes("ฐานภาษี"));
    assert.ok(html.includes(dated.body.reference));
  }
  assert.equal(JSON.stringify(dated), original);
});

test("contact phone imports both supported phone fields without showing undefined", () => {
  const phones = mapContacts([
    {
      contactType: 5,
      contactNumber: " 021234567 ",
      contactMobile: "0812345678",
    },
    { contactType: 7, contactNumber: " ", contactMobile: "0812345678" },
    { contactType: 5 },
  ]);
  assert.deepEqual(
    phones.map((supplier) => supplier.phone),
    ["021234567", "0812345678", ""],
  );
});

test("print settings reject blank headings, oversized text and unsupported paper sizes", () => {
  for (const patch of [
    { companyName: " " },
    { referenceLabel: " " },
    { headerText: "x".repeat(1001) },
    { paperWidth: "A4" },
  ])
    assert.equal(
      receiptPrintSettingsSchema.safeParse({
        ...defaultReceiptPrintSettings,
        ...patch,
      }).success,
      false,
    );
});
