import "server-only";
import Decimal from "decimal.js";
import type { Snapshot } from "../model";
import { payload, purchaseReadback, verifyPurchaseReadback } from "./core";
import { submissionConfig } from "./config";
import { SandboxTransport } from "./transport";
import {
  billGuard,
  billUpdatePayload,
  BillBankSyncError,
} from "./payment-bank-note";

export type BillItemsCheckpoint = {
  beforeGuard: string;
  afterGuard: string;
  remarks: string;
};
export type BillItemsTarget = {
  documentId: string;
  flowId: string;
  flowNumber: string;
  before: Snapshot;
  after: Snapshot;
  recovery?: BillItemsCheckpoint;
};
export class BillItemsSyncError extends Error {
  constructor(
    public code: string,
    message: string,
    public uncertain = false,
  ) {
    super(message);
  }
}
function itemsGuard(data: Record<string, any>) {
  // Also protect unrelated fields that a full-document PUT must carry forward.
  return JSON.stringify([
    billGuard(data),
    billUpdatePayload(data, String(data.remarks || "")),
  ]);
}

function awaiting(data: Record<string, any>) {
  if (
    String(data.status) !== "1" ||
    String(data.statusString).toLowerCase() !== "awaiting" ||
    ![undefined, false, "false"].includes(data.isDelete)
  )
    throw new BillItemsSyncError(
      "bill_not_awaiting",
      "บิล FlowAccount ต้องอยู่สถานะรออนุมัติ และยังไม่จ่ายเงิน จึงแก้รายการสินค้าได้",
    );
}
function verify(
  data: Record<string, any>,
  body: Snapshot,
  target: BillItemsTarget,
) {
  awaiting(data);
  try {
    verifyPurchaseReadback(
      data,
      { ...payload(body, target.documentId), remarks: data.remarks || "" },
      target.flowId,
      target.flowNumber,
    );
    const expected = payload(body, target.documentId);
    for (const key of [
      "subTotal",
      "totalAfterDiscount",
      "discountPercentage",
    ] as const)
      if (!new Decimal(data[key] ?? 0).eq(expected[key]))
        throw Error("amount_changed");
    if (data.isManualVat === true || data.isManualVat === "true")
      throw Error("manual_vat");
    for (const key of [
      "documentWithholdingTaxAmount",
      "documentDeductionAmount",
    ])
      if (!new Decimal(data[key] ?? 0).isZero())
        throw Error("unsupported_deduction");
    billUpdatePayload(data, data.remarks || "");
  } catch {
    throw new BillItemsSyncError(
      "bill_source_changed",
      "บิล FlowAccount ไม่ตรงกับบิลในเว็บ หรือมีรายการภาษี/ส่วนลดพิเศษ กรุณาตรวจสอบบิลก่อนส่งใหม่",
    );
  }
}

export async function syncFlowBillItems(
  target: BillItemsTarget,
  env: Record<string, string | undefined>,
  hooks: {
    beforeRequest: () => Promise<unknown>;
    beforeWrite: (checkpoint: BillItemsCheckpoint) => Promise<void>;
    fetcher?: typeof fetch;
  },
) {
  if (!/^[1-9]\d*$/.test(target.flowId))
    throw new BillItemsSyncError(
      "invalid_flow_id",
      "เลขอ้างอิงบิล FlowAccount ไม่ถูกต้อง",
    );
  const config = submissionConfig(env),
    fetcher = hooks.fetcher || fetch;
  const reader = new SandboxTransport({
    ...config,
    receiptReadOnly: true,
    fetcher,
    beforeRequest: async () => {
      await hooks.beforeRequest();
    },
  });
  const read = async () =>
    purchaseReadback(
      await reader.get("/purchases/" + target.flowId),
      target.flowId,
    ).data;
  const before = await read();
  const remarks = String(before.remarks || "");
  const matches = (guard: string, note: string) =>
    itemsGuard(before) === guard && remarks === note;
  if (
    target.recovery &&
    matches(target.recovery.afterGuard, target.recovery.remarks)
  ) {
    try {
      verify(before, target.after, target);
    } catch {
      throw new BillItemsSyncError(
        "recovery_readback_mismatch",
        "ข้อมูลบิลหลังส่งยังไม่ตรง กรุณาตรวจสอบบิล FlowAccount",
        true,
      );
    }
    return { kind: "synced" as const, flowNumber: target.flowNumber };
  }
  if (
    target.recovery &&
    !matches(target.recovery.beforeGuard, target.recovery.remarks)
  )
    throw new BillItemsSyncError(
      "bill_changed_after_attempt",
      "บิล FlowAccount เปลี่ยนหลังส่งแก้ไข ยังยืนยันผลไม่ได้ กรุณาตรวจสอบบิล",
      true,
    );
  verify(before, target.before, target);
  const calculated = payload(target.after, target.documentId);
  let update: ReturnType<typeof billUpdatePayload>;
  try {
    update = billUpdatePayload(before, remarks);
  } catch (e) {
    throw new BillItemsSyncError(
      "unsupported_bill",
      e instanceof BillBankSyncError ? e.message : "รูปแบบบิลไม่รองรับ",
    );
  }
  for (const key of [
    "subTotal",
    "discountPercentage",
    "discountAmount",
    "totalAfterDiscount",
    "vatAmount",
    "grandTotal",
  ] as const)
    update[key] = calculated[key];
  update.items = calculated.items.map((item, i) => {
    const old = before.items[i];
    return old &&
      String(old.id) === String(item.id) &&
      old.unitName === item.unitName
      ? { ...update.items[i], ...item }
      : { ...item, description: item.name };
  });
  const checkpoint = {
    beforeGuard: itemsGuard(before),
    afterGuard: itemsGuard({ ...before, ...update }),
    remarks,
  };
  if (
    target.recovery &&
    (checkpoint.beforeGuard !== target.recovery.beforeGuard ||
      checkpoint.afterGuard !== target.recovery.afterGuard)
  )
    throw new BillItemsSyncError(
      "correction_changed",
      "ข้อมูลการแก้ไขเปลี่ยนหลังส่ง กรุณาตรวจสอบบิล",
      true,
    );
  // Persist the exact before/after states before any remote write.
  await hooks.beforeWrite(checkpoint);
  const latest = await read();
  if (
    itemsGuard(latest) !== checkpoint.beforeGuard ||
    String(latest.remarks || "") !== remarks
  )
    throw new BillItemsSyncError(
      "bill_changed_before_write",
      "มีผู้แก้บิล FlowAccount ระหว่างดำเนินการ กรุณาตรวจสอบบิล",
    );
  const token = await reader.token();
  await hooks.beforeRequest();
  let attempted = false;
  try {
    attempted = true;
    const response = await fetcher(
      config.baseUrl + "/purchases/" + target.flowId,
      {
        method: "PUT",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(update),
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!response.ok && response.status < 500)
      throw new BillItemsSyncError(
        "flow_update_rejected",
        "FlowAccount ไม่อนุญาตแก้บิล กรุณาตรวจสถานะรออนุมัติแล้วลองใหม่",
      );
    if (response.ok) {
      const result = await response.json();
      if (result?.status === false)
        throw new BillItemsSyncError(
          "flow_update_rejected",
          "FlowAccount ไม่รับการแก้บิล กรุณาตรวจสอบบิลแล้วลองใหม่",
        );
    }
  } catch (e) {
    if (e instanceof BillItemsSyncError) throw e;
    // A timeout can follow a successful update. Read before deciding the outcome.
  }
  try {
    const after = await read();
    verify(after, target.after, target);
    if (
      itemsGuard(after) !== checkpoint.afterGuard ||
      String(after.remarks || "") !== remarks
    )
      throw Error("readback_mismatch");
  } catch {
    throw new BillItemsSyncError(
      "flow_update_uncertain",
      "ยังยืนยันผลแก้บิลไม่ได้ กดส่งคำขออีกครั้งเพื่อตรวจสอบ ระบบยังไม่ปรับยอดคำขอจ่าย",
      attempted,
    );
  }
  return { kind: "synced" as const, flowNumber: target.flowNumber };
}
