import { createHash } from "node:crypto";
import { catalogConfig } from "./config";
import { externalDocumentId, purchaseReadback } from "./core";
import type { Receipt } from "../model";

export function purchaseConnectionKey(env:Record<string,string|undefined>=process.env) {
  const config = catalogConfig(env);
  return createHash("sha256").update(config.baseUrl + "\n" + config.clientId).digest("hex");
}
export type PurchaseStatusObservation = {
  state: "active" | "cancelled" | "deleted";
  name: string;
};
// Absence is accepted only with the explicit application-level not-found response.
// A bare HTTP 404, empty list, missing payload, auth failure or timeout is not deletion.
export function purchaseStatusObservation(raw: unknown, receipt: Receipt, connectionKey: string): PurchaseStatusObservation {
  const response = raw as { status?: unknown; code?: unknown };
  if (response?.status === false && Number(response.code) === 190000) {
    if (receipt.flow_connection_key !== connectionKey) throw new Error("flow_connection_unverified");
    return { state: "deleted", name: "deleted" };
  }
  const { data } = purchaseReadback(raw, receipt.flow_id!);
  if (data.documentSerial !== receipt.flow_number || data.externalDocumentId !== externalDocumentId(receipt.id))
    throw new Error("flow_status_document_mismatch");
  // Sandbox returns a soft-deleted document with its old awaiting status intact.
  // The positive tombstone takes precedence over statusString.
  if (data.isDelete === true || data.isDelete === "true") return { state: "deleted", name: "deleted" };
  if (data.isDelete !== undefined && data.isDelete !== false && data.isDelete !== "false") throw new Error("flow_delete_flag_unrecognized");
  const name = typeof data.statusString === "string" ? data.statusString.trim().toLowerCase() : "";
  if (name === "void") return { state: "cancelled", name };
  if (!["awaiting", "approved", "paid", "partialpaid", "partial-paid", "partiallypaid"].includes(name))
    throw new Error("flow_status_unrecognized");
  return { state: "active", name };
}
