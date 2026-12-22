import type { Draft } from "./model";

export type PaymentIssue = {
  field: "accountName" | "name" | "accountNumber" | "amount";
  message: string;
};

/** Shared by the receipt form and submission checks; drafts may remain incomplete. */
export function paymentIssues(bank: Draft["bank"], amount?: string): PaymentIssue[] {
  const issues: PaymentIssue[] = [];
  const accountName = bank?.accountName?.trim() || "";
  const name = bank?.name?.trim() || "";
  const number = bank?.accountNumber?.trim() || "";
  if (!accountName) issues.push({ field: "accountName", message: "ยังไม่ได้กรอกชื่อบัญชีผู้รับ" });
  else if (accountName.length > 200) issues.push({ field: "accountName", message: "ชื่อบัญชีผู้รับต้องไม่เกิน 200 ตัวอักษร" });
  if (!name) issues.push({ field: "name", message: "ยังไม่ได้กรอกธนาคาร" });
  else if (name.length > 100) issues.push({ field: "name", message: "ชื่อธนาคารต้องไม่เกิน 100 ตัวอักษร" });
  if (!number) issues.push({ field: "accountNumber", message: "ยังไม่ได้กรอกเลขบัญชี" });
  else if (!/^\d{6,20}$/.test(number)) issues.push({ field: "accountNumber", message: "เลขบัญชีต้องเป็นตัวเลข 6–20 หลัก" });
  if (amount !== undefined && (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0))
    issues.push({ field: "amount", message: "ยอดโอนต้องมากกว่า 0 บาท และมีทศนิยมไม่เกิน 2 ตำแหน่ง กรุณาแก้ไขรายการสินค้าหรือส่วนลด" });
  return issues;
}

export function paymentProblem(bank: Draft["bank"], amount?: string): string | null {
  const issues = paymentIssues(bank, amount);
  return issues.length ? "ข้อมูลสำหรับโอนเงินยังไม่ครบหรือไม่ถูกต้อง: " + issues.map(i => i.message).join("; ") + " กรุณาแก้ไขก่อนส่งเข้า FlowAccount" : null;
}
