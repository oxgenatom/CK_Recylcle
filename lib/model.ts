import { z } from "zod";
const decimal = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,4})?$/, "ใช้ทศนิยมไม่เกิน 4 ตำแหน่ง");
export const draftSchema = z.object({
  supplierId: z.string().min(1),
  buyer: z.string().trim().min(1).max(100),
  customerPhone: z.string().trim().max(50).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(
      (s) =>
        !Number.isNaN(Date.parse(s)) &&
        new Date(s).toISOString().slice(0, 10) === s,
    ),
  reference: z.string().max(100),
  notes: z.string().max(1000),
  bank: z.object({
    name: z.string().trim().max(100),
    accountName: z.string().trim().max(200),
    accountNumber: z.string().trim().max(50),
    branch: z.string().trim().max(100),
  }).optional(),
  warehouse: z.string().max(100),
  po: z.string().max(100),
  vatMode: z.enum(["exclusive", "inclusive", "none"]).default("none"),
  discount: decimal,
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: decimal.refine((s) => Number(s) > 0),
        price: decimal,
      }),
    )
    .min(1)
    .max(100),
});
export type Draft = z.infer<typeof draftSchema>;
export type Supplier = {
  phone?: string;
  bank?: Draft["bank"];
  id: string;
  name: string;
  address: string;
  taxId: string;
  branch: string;
  branchCode: string;
  group: number;
  zip: string;
};
export type Product = {
  id: string;
  masterId: string;
  unitId: string | null;
  name: string;
  code: string;
  unit: string;
  price: string;
  type: number;
  vatType: number | null;
};
export type Snapshot = Omit<Draft, "items"> & {
  catalogEnvironment?: string;
  companyName?: string;
  supplier: Supplier;
  items: (Draft["items"][number] & { product: Product })[];
};
export type Status = "draft" | "pending_review" | "approved" | "submitting" | "synced" | "failed" | "unknown";
export type Receipt = {
  payment_request?: { id: string; status: string; paymentNo: string } | null;
  auto_payment_job?: { state: string; errorCode: string | null } | null;
  id: string;
  submission_job?: {status: string; draft_version: number; error_code?: string} | null;
  version: number;
  status: Status;
  body: Snapshot;
  totals: Totals;
  flow_id: string | null;
  flow_number: string | null;
  flow_document_status?: "active" | "cancelled" | "deleted" | null;
  flow_status_name?: string | null;
  flow_checked_at?: string | null;
  flow_connection_key?: string | null;
  mode: string;
  created_at?: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
};
export type Totals = {
  subtotal: string;
  discount: string;
  taxable: string;
  vat: string;
  total: string;
  lines: string[];
};
export type Actor = {
  id: string;
  company: string;
  role: "viewer" | "editor" | "sender" | "admin";
  canReview?: boolean;
  canApprove?: boolean;
  authExpiresAt?: string;
};
