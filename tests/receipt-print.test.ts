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
  payload,
  mockProducts,
  mockSuppliers,
} from "../lib/flowaccount/core";
import type { Receipt } from "../lib/model";
import { calculate } from "../lib/money";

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

test("supplier address can be hidden across bill outputs while retaining stored data and the FlowAccount reference", () => {
  const addressed = {
    ...receipt,
    body: {
      ...receipt.body,
      supplier: { ...receipt.body.supplier, address: "99 ถนนผู้จำหน่าย ระยอง" },
    },
  };
  const original = JSON.stringify(addressed);
  const outbound = payload(addressed.body, addressed.id);
  for (const mode of [{}, { preview: true }, { image: true }]) {
    for (const showSupplierAddress of [true, false]) {
      const html = renderToStaticMarkup(
        createElement(ReceiptPrint, {
          receipt: addressed,
          settings: { ...defaultReceiptPrintSettings, showSupplierAddress },
          ...mode,
        }),
      );
      assert.equal(
        html.includes(addressed.body.supplier.address),
        showSupplierAddress,
      );
      assert.ok(html.includes(addressed.body.supplier.name));
      assert.ok(html.includes("เบอร์โทรศัพท์ลูกค้า: -"));
      assert.ok(html.includes(addressed.body.reference));
      assert.ok(!html.includes("<br/><br/>"));
    }
  }
  assert.equal(JSON.stringify(addressed), original);
  assert.deepEqual(payload(addressed.body, addressed.id), outbound);
  assert.equal(outbound.contactAddress, addressed.body.supplier.address);
  assert.equal(outbound.reference, "ME-20261222-01");
  assert.equal("documentSerial" in outbound, false);
  const { showSupplierAddress, ...legacy } = defaultReceiptPrintSettings;
  assert.equal(
    receiptPrintSettingsSchema.parse(legacy).showSupplierAddress,
    true,
  );
  assert.equal(
    receiptPrintSettingsSchema.safeParse({
      ...legacy,
      showSupplierAddress: "false",
    }).success,
    false,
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

test("VAT-free bills omit all VAT labels in print, previews and saved images while preserving totals", () => {
  const original = JSON.stringify(receipt);
  for (const mode of [{}, { preview: true }, { image: true }]) {
    const html = renderToStaticMarkup(
      createElement(ReceiptPrint, { receipt, ...mode }),
    );
    assert.doesNotMatch(html, /VAT/i);
    for (const [label, value] of [
      ["รวมรายการ", "8.50"],
      ["ส่วนลด", "0.00"],
      ["ยอดรวม", "8.50"],
      ["ยอดสุทธิ (บาท)", "8.50"],
    ])
      assert.ok(html.includes(`<dt>${label}</dt><dd>${value}</dd>`));
  }
  assert.equal(JSON.stringify(receipt), original);
});

test("VAT-inclusive and exclusive bills retain the VAT row and correct price note in every output", () => {
  for (const vatMode of ["inclusive", "exclusive"] as const) {
    const body = {
      ...receipt.body,
      vatMode,
      items: receipt.body.items.map((item) => ({ ...item, price: "107.00" })),
    };
    const taxed = { ...receipt, body, totals: calculate(body) };
    const expected =
      vatMode === "inclusive"
        ? {
            taxable: "100.00",
            vat: "7.00",
            total: "107.00",
            note: "ราคารวม VAT",
          }
        : {
            taxable: "107.00",
            vat: "7.49",
            total: "114.49",
            note: "ราคาไม่รวม VAT",
          };
    for (const mode of [{}, { preview: true }, { image: true }]) {
      const html = renderToStaticMarkup(
        createElement(ReceiptPrint, { receipt: taxed, ...mode }),
      );
      assert.ok(html.includes(`<dt>ยอดรวม</dt><dd>${expected.taxable}</dd>`));
      assert.ok(html.includes(`<dt>VAT</dt><dd>${expected.vat}</dd>`));
      assert.ok(
        html.includes(`<dt>ยอดสุทธิ (บาท)</dt><dd>${expected.total}</dd>`),
      );
      assert.ok(html.includes(`<p>${expected.note}</p>`));
    }
  }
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

test("unit prices preserve four decimal places across printed bills, previews and images", () => {
  const body = {
    ...receipt.body,
    items: [{ ...receipt.body.items[0], quantity: "2.5", price: "12.3456" }],
  };
  const priced = { ...receipt, body, totals: calculate(body) };
  for (const mode of [{}, { preview: true }, { image: true }]) {
    const html = renderToStaticMarkup(
      createElement(ReceiptPrint, { receipt: priced, ...mode }),
    );
    assert.ok(html.includes("× 12.3456"));
    assert.ok(html.includes("<dd>30.86</dd>"));
  }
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
