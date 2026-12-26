import { z } from "zod";
import { receiptReferencePrefixSchema } from "./reference";
import { receiptDateFormats } from "./receipt-date";

export const receiptPrintSettingsSchema = z
  .object({
    companyName: z.string().trim().min(1).max(150),
    documentTitle: z.string().trim().min(1).max(80),
    headerText: z.string().trim().max(1000),
    referenceLabel: z.string().trim().min(1).max(50),
    referencePrefix: receiptReferencePrefixSchema.default("CK"),
    footerText: z.string().trim().max(1000),
    paperWidth: z.enum(["58", "80"]),
    fontSize: z.enum(["small", "normal", "large"]),
    dateFormat: z.enum(receiptDateFormats).default("iso"),
    showSupplierAddress: z.boolean().default(true),
    showBank: z.boolean(),
    showSignature: z.boolean(),
  })
  .strict();

export type ReceiptPrintSettings = z.infer<typeof receiptPrintSettingsSchema>;
export type ReceiptPrintConfiguration = {
  settings: ReceiptPrintSettings;
  version: number;
};
export const defaultReceiptPrintSettings: ReceiptPrintSettings = {
  companyName: "บจก.เอ็มอีรีไซเคิล",
  documentTitle: "ใบรับสินค้า",
  headerText: "",
  referenceLabel: "เลขที่เอกสาร",
  referencePrefix: "CK",
  footerText: "",
  paperWidth: "80",
  fontSize: "normal",
  dateFormat: "iso",
  showSupplierAddress: true,
  showBank: true,
  showSignature: true,
};
