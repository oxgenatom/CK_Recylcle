import test from "node:test";
import assert from "node:assert/strict";
import { receiptImageFilename } from "../lib/receipt-image";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReceiptPrint from "../components/ReceiptPrint";
import { mockProducts, mockSuppliers } from "../lib/flowaccount/core";
import type { Receipt } from "../lib/model";

test("receipt PNG names preserve document references and cannot become file paths", () => {
  assert.equal(
    receiptImageFilename("CK-20261222-05", "id"),
    "CK-20261222-05.png",
  );
  assert.equal(
    receiptImageFilename("", "1234567890"),
    "ใบรับสินค้า-12345678.png",
  );
  assert.equal(receiptImageFilename(". ", "id"), "ใบรับสินค้า.png");
  assert.ok(
    !/[\\/:*?"<>|\u0000-\u001f]/.test(
      receiptImageFilename("../bill:1?\n", "id"),
    ),
  );
});

test("image rendering uses the shared bill content without introducing a second print target", () => {
  const receipt = {
    id: "id",
    status: "draft",
    body: {
      reference: "CK-20261222-05",
      supplier: mockSuppliers[0],
      supplierId: "101",
      buyer: "ผู้ทำรายการ",
      date: "2026-12-22",
      vatMode: "none",
      items: [{ product: mockProducts[0], quantity: "1", price: "8.50" }],
    },
    totals: {
      subtotal: "8.50",
      discount: "0",
      taxable: "8.50",
      vat: "0",
      total: "8.50",
      lines: ["8.50"],
    },
  } as Receipt;
  const html = renderToStaticMarkup(
    createElement(ReceiptPrint, { receipt, image: true }),
  );
  assert.ok(!html.includes("receipt80"));
  for (const text of [
    "receipt-image-sheet",
    "CK-20261222-05",
    "กระดาษรีไซเคิล",
    "8.50",
    "เอกสารพิมพ์จาก Me Recycle",
  ])
    assert.ok(html.includes(text));
});
