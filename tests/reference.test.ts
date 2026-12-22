import test from "node:test";
import assert from "node:assert/strict";
import { receiptReference } from "../lib/reference";
import {
  receiptPrintSettingsSchema,
  defaultReceiptPrintSettings,
} from "../lib/receipt-print-settings";
test("daily bill reference keeps the production two-digit minimum and preserves larger numbers", () => {
  assert.equal(receiptReference("2026-10-20", 1), "CK-20261020-01");
  assert.equal(receiptReference("2026-10-20", 23), "CK-20261020-23");
  assert.equal(receiptReference("2026-10-21", 1), "CK-20261021-01");
  assert.equal(receiptReference("2026-10-20", 100), "CK-20261020-100");
  assert.equal(receiptReference("2026-10-20", 99999), "CK-20261020-99999");
  for (const n of [0, -1, 1.5, 100000])
    assert.throws(() => receiptReference("2026-10-20", n));
});

test("custom prefixes preserve the date and daily sequence, validate input and keep legacy settings compatible", () => {
  assert.equal(receiptReference("2026-12-22", 7, " ME "), "ME-20261222-07");
  assert.equal(
    receiptReference("2026-12-22", 100, "MR-01"),
    "MR-01-20261222-100",
  );
  assert.equal(
    receiptReference("2026-12-22", 1, "รับซื้อ"),
    "รับซื้อ-20261222-01",
  );
  for (const prefix of [
    "",
    " ",
    "-ME",
    "ME-",
    "ME--A",
    "../ME",
    "ME A",
    "<script>",
    "A".repeat(21),
  ]) {
    assert.throws(() => receiptReference("2026-12-22", 1, prefix));
    assert.equal(
      receiptPrintSettingsSchema.safeParse({
        ...defaultReceiptPrintSettings,
        referencePrefix: prefix,
      }).success,
      false,
    );
  }
  const { referencePrefix, ...legacy } = defaultReceiptPrintSettings;
  assert.equal(receiptPrintSettingsSchema.parse(legacy).referencePrefix, "CK");
});
