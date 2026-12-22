import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDay } from "../lib/daily-report";
import { calculate } from "../lib/money";
import type { Receipt, Snapshot } from "../lib/model";

function receipt(status: Receipt["status"], unit: string, quantity: string, supplierId = "s1"): Receipt {
  const body = { supplierId, items: [{ productId: "p1", quantity, price: "0.10", product: { name: "กระดาษ", unit } }], vatMode: "none", discount: "0" } as Snapshot;
  return { status, body, totals: calculate(body) } as Receipt;
}
test("daily summary keeps decimal sums exact, separates units and document statuses", () => {
  const result = summarizeDay([receipt("draft", "กก.", "1"), receipt("synced", "กก.", "2"), receipt("unknown", "ถุง", "1", "s2")]);
  assert.equal(result.total, "0.40");
  assert.equal(result.syncedTotal, "0.20");
  assert.equal(result.suppliers, 2);
  assert.equal(result.count, 3);
  assert.equal(result.statuses.find((s) => s.status === "unknown")?.total, "0.10");
  assert.equal(result.products.find((p) => p.unit === "กก.")?.quantity, "3");
  assert.equal(result.products.find((p) => p.unit === "กก.")?.amount, "0.30");
  assert.equal(result.products.length, 2);
});
test("empty day returns zero totals", () => {
  const result = summarizeDay([]);
  assert.equal(result.total, "0.00");
  assert.equal(result.syncedTotal, "0.00");
  assert.equal(result.count, 0);
  assert.deepEqual(result.products, []);
});
test("cancelled and deleted receipts retain history with zero contribution to money, suppliers and stock quantities", () => {
  const cancelled = { ...receipt("synced", "กก.", "100", "excluded-only"), flow_document_status: "cancelled" as const };
  const deleted = { ...receipt("synced", "ถุง", "200", "excluded-only"), flow_document_status: "deleted" as const };
  const result = summarizeDay([receipt("synced", "กก.", "2"), receipt("draft", "กก.", "1"), cancelled, deleted]);
  assert.equal(result.count, 4); assert.equal(result.excludedCount, 2);
  assert.equal(result.total, "0.30"); assert.equal(result.syncedTotal, "0.20");
  assert.equal(result.suppliers, 1);
  assert.equal(result.statuses.find(s => s.status === "cancelled")?.total, "0.00");
  assert.equal(result.statuses.find(s => s.status === "deleted")?.count, 1);
  assert.equal(result.products.length, 1); assert.equal(result.products[0].quantity, "3");
  assert.equal(summarizeDay([cancelled, deleted]).total, "0.00");
});
