import test from "node:test";
import assert from "node:assert/strict";
import { formatReceiptDate } from "../lib/receipt-date";
import {
  defaultReceiptPrintSettings,
  receiptPrintSettingsSchema,
} from "../lib/receipt-print-settings";

test("Thai bill dates use full month names and Buddhist years without a time-zone shift", () => {
  assert.equal(formatReceiptDate("2026-12-11", "thai-long"), "11 ธันวาคม 2569");
  assert.equal(formatReceiptDate("2026-01-01", "thai-long"), "1 มกราคม 2569");
  assert.equal(formatReceiptDate("2026-12-31", "thai-long"), "31 ธันวาคม 2569");
  assert.equal(
    formatReceiptDate("2024-02-29", "thai-long"),
    "29 กุมภาพันธ์ 2567",
  );
  assert.equal(formatReceiptDate("2026-12-11"), "2026-12-11");
  for (const invalid of ["", "2023-02-29", "2026-13-01", "invalid"])
    assert.equal(formatReceiptDate(invalid, "thai-long"), invalid);
});

test("legacy print settings retain ISO dates, and unsupported date styles are rejected", () => {
  const { dateFormat, ...legacy } = defaultReceiptPrintSettings;
  assert.equal(receiptPrintSettingsSchema.parse(legacy).dateFormat, "iso");
  assert.equal(
    receiptPrintSettingsSchema.safeParse({ ...legacy, dateFormat: "thai-long" })
      .success,
    true,
  );
  assert.equal(
    receiptPrintSettingsSchema.safeParse({
      ...legacy,
      dateFormat: "unsupported",
    }).success,
    false,
  );
});
