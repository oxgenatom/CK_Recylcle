import { z } from "zod";
import {
  draftSchema,
  type Snapshot,
  type Product,
  type Totals,
} from "../model";

export const billCorrectionInput = z
  .object({
    version: z.number().int().positive(),
    sourceVersion: z.number().int().positive(),
    items: draftSchema.shape.items,
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();

export type BillCorrectionView = {
  reference: string;
  flowNumber: string;
  sourceVersion: number;
  items: Snapshot["items"];
  products: Product[];
  vatMode: Snapshot["vatMode"];
  discount: string;
  totals: Totals;
  originalTotals: Totals;
  reason: string;
  state: string;
  canEdit: boolean;
};

export function canCorrectReturnedBill(
  row: Record<string, any>,
  actor: { id: string; role: string },
) {
  return (
    !!row.source_document_id &&
    row.status === "returned" &&
    (actor.role === "admin" ||
      (actor.role === "editor" && row.created_by === actor.id))
  );
}

export function canSubmitBillCorrection(
  row: Record<string, any>,
  actor: { id: string; role: string },
) {
  const correction = row.source_snapshot?.billCorrection;
  return (
    canCorrectReturnedBill(row, actor) &&
    !!correction &&
    (correction.state !== "synced" ||
      correction.syncedPaymentVersion === row.version)
  );
}

export function billCorrectionLocks(row: Record<string, any>) {
  return ["preparing", "sending", "uncertain"].includes(
    row.source_snapshot?.billCorrection?.state,
  );
}
export function billCorrectionBusy(row: Record<string, any>) {
  const correction = row.source_snapshot?.billCorrection;
  return (
    ["preparing", "sending"].includes(correction?.state) &&
    Date.parse(correction.leaseUntil || "") > Date.now()
  );
}
export function billCorrectionPending(row: Record<string, any>) {
  const correction = row.source_snapshot?.billCorrection;
  return !!correction && correction.state !== "synced";
}
