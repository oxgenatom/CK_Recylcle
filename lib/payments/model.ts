import { z } from "zod";
export const paymentInput = z
  .object({
    recipientName: z.string().trim().min(1).max(200),
    bankName: z.string().trim().min(1).max(100),
    accountNumber: z
      .string()
      .regex(/^\d{6,20}$/, "เลขบัญชีต้องเป็นตัวเลข 6–20 หลัก"),
    amount: z
      .string()
      .regex(
        /^\d{1,12}(\.\d{1,2})?$/,
        "ยอดเงินต้องเป็นจำนวนบวก ทศนิยมไม่เกิน 2 หลัก",
      )
      .refine((x) => Number(x) > 0),
    description: z.string().trim().min(1).max(2000),
  })
  .strict();
export type PaymentInput = z.infer<typeof paymentInput>;
export const paymentCreateInput = paymentInput.extend({
  sourceDocumentId: z.uuid().optional(),
});
export type PaymentStatus =
  "draft" | "pending" | "returned" | "paid" | "cancelled";
export type Payment = {
  id: string;
  paymentNo: string;
  status: PaymentStatus;
  version: number;
  recipientName: string;
  bankName: string;
  accountNumber: string;
  amount: string;
  description: string;
  createdBy: string;
  createdAt: string;
  paidAt: string | null;
  confirmedAt: string | null;
  paidBy: string | null;
  updatedAt: string;
  reason: string;
  notificationStatus?: string;
  sourceDocumentId?: string | null;
  sourceVersion?: number | null;
  sourceReference?: string | null;
};
export type PaymentAttachment = {
  id: string;
  paymentId: string;
  type: "supporting" | "slip";
  name: string;
  mime: string;
  size: number;
  uploadedBy: string;
  createdAt: string;
};
export type PaymentCapabilities = {
  canEdit: boolean;
  canSubmit: boolean;
  canReturn: boolean;
  canCancel: boolean;
  canConfirmPaid: boolean;
};
export function paymentCapabilities(
  p: Payment,
  actor: { id: string; role: string },
): PaymentCapabilities {
  const owner = p.createdBy === actor.id,
    admin = actor.role === "admin",
    editable = ["draft", "returned"].includes(p.status);
  return {
    canEdit: owner && editable && ["editor", "admin"].includes(actor.role),
    canSubmit: owner && editable && ["editor", "admin"].includes(actor.role),
    canReturn: admin && p.status === "pending",
    canCancel:
      (admin && ["draft", "returned", "pending"].includes(p.status)) ||
      (owner && editable && actor.role!=="viewer"),
    canConfirmPaid: admin && p.status === "pending",
  };
}
