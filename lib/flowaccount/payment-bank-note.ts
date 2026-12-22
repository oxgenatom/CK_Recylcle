import "server-only";
import Decimal from "decimal.js";
import type { Snapshot } from "../model";
import { submissionConfig } from "./config";
import { SandboxTransport } from "./transport";
import { payload, purchaseReadback, verifyPurchaseReadback } from "./core";

export type BillBankDetails = {
  recipientName: string;
  bankName: string;
  accountNumber: string;
};
export type BillBankCheckpoint = {
  guard: string;
  originalRemarks: string;
  expectedRemarks: string;
};
export type BillBankTarget = {
  documentId: string;
  flowId: string;
  flowNumber: string;
  body: Snapshot;
  bank: BillBankDetails;
  recovery?: BillBankCheckpoint;
};
export class BillBankSyncError extends Error {
  constructor(
    public code: string,
    message: string,
    public uncertain = false,
  ) {
    super(message);
  }
}
const updateFields = [
  "companyName",
  "companyNameEn",
  "companyAddress",
  "companyAddressEn",
  "companyTaxId",
  "companyBranch",
  "companyBranchEn",
  "companyPhone",
  "companyMobile",
  "companyFax",
  "companyWebsite",
  "contactCode",
  "contactId",
  "contactName",
  "contactAddress",
  "contactTaxId",
  "contactBranch",
  "contactPerson",
  "contactEmail",
  "contactNumber",
  "contactZipCode",
  "contactGroup",
  "publishedOn",
  "creditType",
  "creditDays",
  "dueDate",
  "salesName",
  "projectName",
  "reference",
  "isVatInclusive",
  "useReceiptDeduction",
  "subTotal",
  "discountPercentage",
  "discountAmount",
  "totalAfterDiscount",
  "isVat",
  "isManualVat",
  "vatAmount",
  "grandTotal",
  "documentShowWithholdingTax",
  "documentWithholdingTaxPercentage",
  "documentWithholdingTaxAmount",
  "documentDeductionType",
  "documentDeductionAmount",
  "internalNotes",
  "showSignatureOrStamp",
  "externalDocumentId",
  "documentReference",
] as const;
const itemFields = [
  "id",
  "type",
  "name",
  "description",
  "quantity",
  "unitName",
  "pricePerUnit",
  "total",
  "sellChartOfAccountCode",
  "buyChartOfAccountCode",
] as const;
const numericFields = new Set([
  "subTotal",
  "discountPercentage",
  "discountAmount",
  "totalAfterDiscount",
  "vatAmount",
  "grandTotal",
  "documentWithholdingTaxPercentage",
  "documentWithholdingTaxAmount",
  "documentDeductionAmount",
]);
function pick(source: Record<string, any>, fields: readonly string[]) {
  return Object.fromEntries(
    fields
      .filter((k) => source[k] !== undefined && source[k] !== null)
      .map((k) => [k, source[k]]),
  );
}
export function billBankRemarks(
  remarks: string,
  documentId: string,
  bank: BillBankDetails,
) {
  if (
    !/^[a-f0-9-]{36}$/.test(documentId) ||
    !/^\d{6,20}$/.test(bank.accountNumber) ||
    [bank.recipientName, bank.bankName].some(
      (x) => !x.trim() || /[\r\n]/.test(x),
    )
  )
    throw new BillBankSyncError(
      "invalid_bank_details",
      "ข้อมูลบัญชีสำหรับบิลไม่ถูกต้อง",
    );
  const start = `[CK-BANK:${documentId}]`,
    end = `[/CK-BANK:${documentId}]`;
  const block = [
    start,
    "ข้อมูลบัญชีสำหรับบิลนี้",
    `ชื่อบัญชี: ${bank.recipientName}`,
    `ธนาคาร: ${bank.bankName}`,
    `เลขบัญชี: ${bank.accountNumber}`,
    end,
  ].join("\n");
  const first = remarks.indexOf(start),
    last = remarks.indexOf(end);
  if (first < 0 && last < 0) return (remarks ? remarks + "\n\n" : "") + block;
  if (
    first < 0 ||
    last < first ||
    remarks.indexOf(start, first + start.length) >= 0 ||
    remarks.indexOf(end, last + end.length) >= 0
  )
    throw new BillBankSyncError(
      "bank_note_marker_conflict",
      "หมายเหตุบัญชีใน FlowAccount เปลี่ยนไป กรุณาตรวจบิลก่อนส่งใหม่",
    );
  return remarks.slice(0, first) + block + remarks.slice(last + end.length);
}
export function billUpdatePayload(
  data: Record<string, any>,
  remarks: string,
): Record<string, unknown> & { items: Record<string, unknown>[] } {
  if (!Array.isArray(data.items) || !data.items.length)
    throw new BillBankSyncError(
      "invalid_bill_items",
      "รายการสินค้าในบิลไม่ถูกต้อง",
    );
  const fields = pick(data, updateFields);
  const number = (value: unknown) => {
    const n = new Decimal(String(value)).toNumber();
    if (!Number.isFinite(n))
      throw new BillBankSyncError(
        "invalid_bill_number",
        "ตัวเลขในบิล FlowAccount ไม่ถูกต้อง",
      );
    return n;
  };
  for (const key of [
    ...numericFields,
    "contactId",
    "contactGroup",
    "creditType",
    "creditDays",
    "documentDeductionType",
  ])
    if (fields[key] !== undefined) fields[key] = number(fields[key]);
  for (const key of [
    "isVat",
    "isVatInclusive",
    "isManualVat",
    "useReceiptDeduction",
    "documentShowWithholdingTax",
  ])
    if (fields[key] !== undefined) {
      if (![true, false, "true", "false"].includes(fields[key]))
        throw new BillBankSyncError(
          "invalid_bill_flag",
          "รูปแบบภาษีในบิล FlowAccount ไม่ถูกต้อง",
        );
      fields[key] = fields[key] === true || fields[key] === "true";
    }
  return {
    ...fields,
    recordId: 0,
    documentStructureType: "UpdateSimpleDocument",
    remarks,
    items: data.items.map((item: Record<string, any>) => {
      if (
        ["discountAmount", "withHeldPerItem", "withHeldPerItemValue"].some(
          (key) => !new Decimal(item[key] || 0).isZero(),
        )
      )
        throw new BillBankSyncError(
          "unsupported_bill_item",
          "บิลมีส่วนลดหรือหักภาษีแยกรายการ กรุณาตรวจบิลก่อนแก้หมายเหตุ",
        );
      const result = pick(item, itemFields);
      for (const key of ["id", "type", "quantity", "pricePerUnit", "total"])
        if (result[key] !== undefined) result[key] = number(result[key]);
      return result;
    }),
  };
}
export function billGuard(data: Record<string, any>) {
  const fields = [
    "documentId",
    "documentSerial",
    "externalDocumentId",
    "status",
    "statusString",
    "contactId",
    "contactName",
    "contactAddress",
    "contactTaxId",
    "contactBranch",
    "contactPerson",
    "contactEmail",
    "contactNumber",
    "contactZipCode",
    "contactGroup",
    "publishedOn",
    "dueDate",
    "creditType",
    "creditDays",
    "salesName",
    "reference",
    "isVatInclusive",
    "isVat",
    "isManualVat",
    "subTotal",
    "discountPercentage",
    "discountAmount",
    "totalAfterDiscount",
    "vatAmount",
    "grandTotal",
    "documentShowWithholdingTax",
    "documentWithholdingTaxPercentage",
    "documentWithholdingTaxAmount",
    "documentDeductionType",
    "documentDeductionAmount",
    "internalNotes",
  ];
  const value = (key: string, v: any) => {
    if (numericFields.has(key)) return new Decimal(v ?? 0).toFixed();
    if (["publishedOn", "dueDate"].includes(key))
      return String(v || "").slice(0, 10);
    if (
      [
        "isVatInclusive",
        "isVat",
        "isManualVat",
        "documentShowWithholdingTax",
      ].includes(key)
    )
      return v === true || v === "true";
    return v == null ? "" : String(v);
  };
  const stable = Object.fromEntries(
    fields.map((key) => [key, value(key, data[key])]),
  );
  return JSON.stringify({
    ...stable,
    items: data.items.map((item: Record<string, any>) =>
      Object.fromEntries(
        itemFields.map((key) => [
          key,
          ["quantity", "pricePerUnit", "total"].includes(key)
            ? new Decimal(item[key] ?? 0).toFixed()
            : value(key, item[key]),
        ]),
      ),
    ),
  });
}
export async function syncFlowBillBankNote(
  target: BillBankTarget,
  env: Record<string, string | undefined>,
  hooks: {
    beforeRequest: () => Promise<unknown>;
    beforeWrite: (checkpoint: BillBankCheckpoint) => Promise<void>;
    fetcher?: typeof fetch;
  },
) {
  const config = submissionConfig(env),
    fetcher = hooks.fetcher || fetch;
  if (!/^[1-9]\d*$/.test(target.flowId))
    throw new BillBankSyncError(
      "invalid_flow_id",
      "เลขอ้างอิงบิล FlowAccount ไม่ถูกต้อง",
    );
  const reader = new SandboxTransport({
    ...config,
    receiptReadOnly: true,
    beforeRequest: async () => {
      await hooks.beforeRequest();
    },
    fetcher,
  });
  const read = async () => {
    const { data } = purchaseReadback(
      await reader.get("/purchases/" + target.flowId),
      target.flowId,
    );
    if (
      String(data.status) !== "1" ||
      String(data.statusString).toLowerCase() !== "awaiting" ||
      data.isDelete === true ||
      data.isDelete === "true"
    )
      throw new BillBankSyncError(
        "bill_not_awaiting",
        "บิลใน FlowAccount ต้องอยู่สถานะรออนุมัติ จึงแก้หมายเหตุบัญชีได้",
      );
    try {
      verifyPurchaseReadback(
        data,
        {
          ...payload(target.body, target.documentId),
          remarks: data.remarks || "",
        },
        target.flowId,
        target.flowNumber,
      );
    } catch {
      throw new BillBankSyncError(
        "bill_source_changed",
        "ข้อมูลบิลใน FlowAccount ไม่ตรงกับบิลต้นทาง กรุณาตรวจสอบก่อนส่งใหม่",
      );
    }
    return data;
  };
  const before = await read();
  const originalRemarks = String(before.remarks || ""),
    expectedRemarks = billBankRemarks(
      originalRemarks,
      target.documentId,
      target.bank,
    ),
    guard = billGuard(before);
  if (target.recovery && guard !== target.recovery.guard)
    throw new BillBankSyncError(
      "bill_changed_after_attempt",
      "บิลใน FlowAccount เปลี่ยนหลังส่งคำขอ กรุณาตรวจสอบบิล",
      true,
    );
  if (originalRemarks === expectedRemarks)
    return { kind: "synced" as const, flowNumber: target.flowNumber };
  if (target.recovery && originalRemarks !== target.recovery.originalRemarks)
    throw new BillBankSyncError(
      "remarks_changed_after_attempt",
      "หมายเหตุใน FlowAccount เปลี่ยนหลังส่งคำขอ กรุณาตรวจสอบบิล",
      true,
    );
  const update = billUpdatePayload(before, expectedRemarks);
  const token = await reader.token();
  await hooks.beforeRequest();
  await hooks.beforeWrite({ guard, originalRemarks, expectedRemarks });
  let uncertain = false;
  try {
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
      throw new BillBankSyncError(
        "flow_update_http_" + response.status,
        "FlowAccount ยังไม่อนุญาตแก้หมายเหตุบิล กรุณาตรวจสถานะและลองใหม่",
      );
    if (response.status >= 500) uncertain = true;
    else {
      try {
        const body = await response.json();
        if (body?.status === false)
          throw new BillBankSyncError(
            "flow_update_rejected",
            "FlowAccount ไม่รับการแก้หมายเหตุบิล กรุณาตรวจบิลและลองใหม่",
          );
      } catch (e) {
        if (e instanceof BillBankSyncError) throw e;
        uncertain = true;
      }
    }
  } catch (e) {
    if (e instanceof BillBankSyncError) throw e;
    uncertain = true;
  }
  try {
    const after = await read();
    if (
      billGuard(after) !== guard ||
      String(after.remarks || "") !== expectedRemarks
    )
      throw new BillBankSyncError(
        "flow_readback_mismatch",
        "ยังยืนยันผลแก้หมายเหตุบิลไม่ได้ กดส่งคำขออีกครั้งเพื่อตรวจสอบ",
        true,
      );
  } catch (e) {
    if (e instanceof BillBankSyncError && e.uncertain) throw e;
    throw new BillBankSyncError(
      uncertain ? "flow_update_uncertain" : "flow_readback_failed",
      "ยังยืนยันผลแก้หมายเหตุบิลไม่ได้ กดส่งคำขออีกครั้งเพื่อตรวจสอบ",
      true,
    );
  }
  return { kind: "synced" as const, flowNumber: target.flowNumber };
}
