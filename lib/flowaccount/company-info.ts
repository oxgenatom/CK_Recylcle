import { z } from "zod";
import { receiptPrintSettingsSchema } from "../receipt-print-settings";

const text = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value || "");
const responseSchema = z.object({
  status: z.literal(true),
  data: z.object({
    // Optional metadata in FlowAccount's response, never used for authorization.
    companyId: z.unknown().transform((value): string | number | null => {
      if (typeof value === "string") {
        const id = value.trim();
        return id.length > 0 && id.length <= 200 ? id : null;
      }
      return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0
        ? value
        : null;
    }),
    // FlowAccount's documented Thai company-name field contains this typo.
    compnayName: text,
    companyName: text,
    companyNameEn: text,
    companyAddress: text,
    companyAddressEn: text,
    companyZipCode: text,
    companyTaxId: text,
    companyBranch: text,
    companyBranchEn: text,
    companyBranchCode: text,
    companyPhone: text,
    companyMobile: text,
    companyWebsite: text,
  }),
});

export type CompanyHeader = {
  companyId: string | number | null;
  companyName: string;
  headerText: string;
};
export type CompanyHeaderImport = CompanyHeader & {
  source: "flowaccount" | "mock";
  fetchedAt: string;
};

export function companyHeader(raw: unknown): CompanyHeader {
  const { data } = responseSchema.parse(raw);
  const companyName = receiptPrintSettingsSchema.shape.companyName.parse(
    data.compnayName || data.companyName || data.companyNameEn,
  );
  const address = data.companyAddress || data.companyAddressEn;
  const addressWithZip =
    data.companyZipCode && !address.includes(data.companyZipCode)
      ? [address, data.companyZipCode].filter(Boolean).join(" ")
      : address;
  const branch = data.companyBranch || data.companyBranchEn;
  const branchWithCode =
    data.companyBranchCode && !branch.includes(data.companyBranchCode)
      ? [branch, `รหัสสาขา ${data.companyBranchCode}`]
          .filter(Boolean)
          .join(" · ")
      : branch;
  const samePhone =
    data.companyPhone.replace(/\D/g, "") ===
    data.companyMobile.replace(/\D/g, "");
  const headerText = [
    addressWithZip,
    branchWithCode,
    data.companyTaxId && `เลขประจำตัวผู้เสียภาษี: ${data.companyTaxId}`,
    data.companyPhone && `โทร. ${data.companyPhone}`,
    data.companyMobile && !samePhone && `มือถือ: ${data.companyMobile}`,
    data.companyWebsite && `เว็บไซต์: ${data.companyWebsite}`,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    companyId: data.companyId,
    companyName,
    headerText: receiptPrintSettingsSchema.shape.headerText.parse(headerText),
  };
}

export const mockCompanyInfo = {
  status: true,
  data: {
    companyId: 10001,
    compnayName: "บริษัท รีไซเคิลตัวอย่าง จำกัด",
    companyAddress: "99 ถนนตัวอย่าง กรุงเทพฯ",
    companyZipCode: "10100",
    companyTaxId: "0100000000000",
    companyBranch: "สำนักงานใหญ่",
    companyBranchCode: "00000",
    companyPhone: "02-123-4567",
  },
};
