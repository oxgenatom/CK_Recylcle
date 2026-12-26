import type { Receipt, Supplier } from "@/lib/model";
import { printBank } from "@/lib/print-bank";
import { formatMoney, formatQuantity, formatUnitPrice } from "@/lib/format-money";
import { excludedFromReport } from "@/lib/receipt-status";
import { formatReceiptDate } from "@/lib/receipt-date";
import type { CSSProperties } from "react";
import {
  defaultReceiptPrintSettings,
  type ReceiptPrintSettings,
} from "@/lib/receipt-print-settings";
export default function ReceiptPrint({
  receipt: r,
  supplier,
  settings = defaultReceiptPrintSettings,
  preview = false,
  image = false,
}: {
  receipt: Receipt;
  supplier?: Supplier;
  settings?: ReceiptPrintSettings;
  preview?: boolean;
  image?: boolean;
}) {
  const { bank, current } = printBank(r, supplier);
  const hasVat = r.body.vatMode !== "none";
  const style = {
    "--receipt-width": settings.paperWidth === "58" ? "50mm" : "72mm",
    "--receipt-font": { small: "11px", normal: "12px", large: "14px" }[
      settings.fontSize
    ],
  } as CSSProperties;
  return (
    <section
      className={`${image ? "receipt-image-sheet" : "receipt80"} receipt-sheet${preview || image ? " receipt-preview" : ""}`}
      style={style}
      aria-label={`ใบรับสินค้าสำหรับพิมพ์ ${settings.paperWidth} มม.`}
    >
      <h1>{settings.companyName}</h1>
      {settings.headerText && (
        <p className="print-header">{settings.headerText}</p>
      )}
      <h2>{settings.documentTitle}</h2>
      {excludedFromReport(r) && (
        <p>
          <strong>เอกสารยกเลิก/ลบแล้ว · ไม่นับยอดในรายงาน</strong>
        </p>
      )}
      <p>
        {settings.referenceLabel}: {r.body.reference || "-"}
      </p>
      <p>
        วันที่: {formatReceiptDate(r.body.date, settings.dateFormat)}
        <br />
        ผู้จำหน่าย: {r.body.supplier.name}
        <br />
        {settings.showSupplierAddress && r.body.supplier.address && (
          <>
            {r.body.supplier.address}
            <br />
          </>
        )}
        เบอร์โทรศัพท์ลูกค้า:{" "}
        {(r.body.customerPhone ?? r.body.supplier.phone)?.trim() || "-"}
        <br />
        ผู้ทำรายการ: {r.body.buyer}
      </p>
      <hr />
      {r.body.items.map((line, i) => (
        <div className="print-item" key={i}>
          <strong>
            {i + 1}. {line.product.name}
          </strong>
          <div>
            {formatQuantity(line.quantity)} {line.product.unit} ×{" "}
            {formatUnitPrice(line.price)}
            <span>{formatMoney(r.totals.lines[i])}</span>
          </div>
        </div>
      ))}
      <hr />
      <dl>
        {[
          ["รวมรายการ", r.totals.subtotal],
          ["ส่วนลด", r.totals.discount],
          ["ยอดรวม", r.totals.taxable],
          ...(hasVat ? [["VAT", r.totals.vat]] : []),
          ["ยอดสุทธิ (บาท)", r.totals.total],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{formatMoney(value)}</dd>
          </div>
        ))}
      </dl>
      {hasVat && (
        <p>ราคา{r.body.vatMode === "inclusive" ? "รวม VAT" : "ไม่รวม VAT"}</p>
      )}
      {r.body.notes && <p>หมายเหตุ: {r.body.notes}</p>}
      {settings.showBank && bank && (
        <div className="print-bank">
          {current && <p>ข้อมูลบัญชีปัจจุบันจาก FlowAccount</p>}
          {(
            [
              ["ธนาคาร", bank.name],
              ["ชื่อบัญชี", bank.accountName],
              ["เลขที่บัญชี", bank.accountNumber],
              ["สาขา", bank.branch],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <p key={label}>
                  {label}: {value}
                </p>
              ),
          )}
        </div>
      )}
      <hr />
      {settings.showSignature && <p>ผู้รับสินค้า __________________</p>}
      {settings.footerText && (
        <p className="print-footer">{settings.footerText}</p>
      )}
      <p>
        เอกสารพิมพ์จาก Me Recycle
        <br />
        ไม่ใช่ใบกำกับภาษี
      </p>
    </section>
  );
}
