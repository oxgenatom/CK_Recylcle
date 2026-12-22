import Decimal from "decimal.js";
import type { Receipt } from "./model";
import { excludedFromReport, receiptStatusKey } from "./receipt-status";

export function summarizeDay(receipts: Receipt[]) {
  const statuses = new Map<string, { count: number; total: Decimal }>();
  const products = new Map<string, { name: string; unit: string; quantity: Decimal; amount: Decimal }>();
  let total = new Decimal(0), syncedTotal = new Decimal(0);
  for (const receipt of receipts) {
    const statusKey = receiptStatusKey(receipt);
    const status = statuses.get(statusKey) || { count: 0, total: new Decimal(0) };
    status.count++;
    statuses.set(statusKey, status);
    if (excludedFromReport(receipt)) continue;
    total = total.plus(receipt.totals.total);
    if (receipt.status === "synced") syncedTotal = syncedTotal.plus(receipt.totals.total);
    status.total = status.total.plus(receipt.totals.total);
    for (const [index, item] of receipt.body.items.entries()) {
      const key = JSON.stringify([item.productId, item.product.unit]);
      const product = products.get(key) || { name: item.product.name, unit: item.product.unit, quantity: new Decimal(0), amount: new Decimal(0) };
      product.quantity = product.quantity.plus(item.quantity);
      product.amount = product.amount.plus(receipt.totals.lines[index]);
      products.set(key, product);
    }
  }
  return {
    count: receipts.length,
    excludedCount: receipts.filter(excludedFromReport).length,
    suppliers: new Set(receipts.filter(r => !excludedFromReport(r)).map((r) => r.body.supplierId)).size,
    total: total.toFixed(2),
    syncedTotal: syncedTotal.toFixed(2),
    statuses: Array.from(statuses, ([status, value]) => ({ status, count: value.count, total: value.total.toFixed(2) })),
    products: Array.from(products.values(), (p) => ({ ...p, quantity: p.quantity.toFixed(), amount: p.amount.toFixed(2) })).sort((a, b) => a.name.localeCompare(b.name, "th")),
  };
}
export type DailyReport = ReturnType<typeof summarizeDay> & { date: string; receipts: Receipt[] };
