import type { Receipt } from "./model";

export const receiptStatusLabels: Record<string, string> = {
  draft: "ฉบับร่าง · ยังไม่ส่งเข้า FlowAccount", pending_review: "รอตรวจทาน",
  approved: "อนุมัติพร้อมส่ง", submitting: "กำลังส่ง", synced: "สร้างเอกสารแล้ว",
  failed: "ส่งไม่สำเร็จ", unknown: "รอตรวจสอบ · ห้ามส่งซ้ำ",
  cancelled: "ยกเลิกใน FlowAccount", deleted: "ลบใน FlowAccount",
};
export const flowStatusNames: Record<string, string> = { awaiting: "รออนุมัติ", approved: "อนุมัติแล้ว", paid: "ชำระเงินแล้ว", partialpaid: "ชำระเงินบางส่วน", "partial-paid": "ชำระเงินบางส่วน", partiallypaid: "ชำระเงินบางส่วน", void: "ยกเลิก", deleted: "ลบแล้ว" };
export function excludedFromReport(receipt: Pick<Receipt, "flow_document_status">) {
  return receipt.flow_document_status === "cancelled" || receipt.flow_document_status === "deleted";
}
export function receiptStatusKey(receipt: Pick<Receipt, "status" | "flow_document_status" | "submission_job">) {
  return excludedFromReport(receipt) ? receipt.flow_document_status! : receipt.status;
}
export function receiptStatusLabel(receipt: Pick<Receipt, "status" | "flow_document_status" | "submission_job">) {
  if (receipt.status !== "synced" && receipt.status !== "unknown") {
    if (["queued", "running"].includes(receipt.submission_job?.status || "")) return "กำลังส่งเข้า FlowAccount";
    if (receipt.submission_job?.status === "blocked") return "ส่งไม่สำเร็จ · เปิดดูรายละเอียด";
  }
  const key = receiptStatusKey(receipt);
  return receiptStatusLabels[key] || key;
}
