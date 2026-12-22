import Decimal from "decimal.js";
import { formatMoney } from "../format-money";

export type DailyPaymentRow = {
  reference: string;
  recipientName: string;
  bankName: string;
  accountNumber: string;
  amount: string;
  paid: boolean;
};
export function validReportDate(date: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  );
}
export function bangkokReportClock(now: Date) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (name: string) => parts.find((p) => p.type === name)!.value;
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}
const clean = (value: string) =>
  value
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 200);
export function buildDailyPaymentSummary(
  date: string,
  rows: DailyPaymentRow[],
) {
  if (!validReportDate(date)) throw new Error("invalid_report_date");
  let total = new Decimal(0),
    paidTotal = new Decimal(0),
    paidCount = 0;
  for (const row of rows) {
    if (
      !/^\d+(\.\d{1,2})?$/.test(row.amount) ||
      new Decimal(row.amount).isNegative()
    )
      throw new Error("invalid_report_amount");
    total = total.plus(row.amount);
    if (row.paid) {
      paidTotal = paidTotal.plus(row.amount);
      paidCount++;
    }
  }
  const [year, month, day] = date.split("-").map(Number);
  const header = [
    "สรุปรายการจ่ายประจำวัน",
    `วันที่ ${day}/${month}/${String(year + 543).slice(-2)}`,
    `มี ${rows.length} รายการ`,
    `ยอดรวม ${formatMoney(total.toFixed(2))} บาท`,
    `✅ ยืนยันจ่ายแล้ว ${paidCount} รายการ · ${formatMoney(paidTotal.toFixed(2))} บาท`,
    `❌ ยังไม่ยืนยันจ่าย ${rows.length - paidCount} รายการ · ${formatMoney(total.minus(paidTotal).toFixed(2))} บาท`,
    "สถานะจากเว็บ CK ณ เวลาสร้างรายงาน",
  ].join("\n");
  const blocks = rows.map((row, index) => {
    const cash = /เงินสด|cash/i.test(row.bankName);
    const account = clean(row.accountNumber);
    return (
      `${index + 1}.${row.paid ? "✅" : "❌"}${clean(row.reference)} ${clean(row.recipientName)} ${clean(row.bankName)}\n` +
      `${cash ? "ยอดเงิน" : account ? account + " ยอดโอน" : "ไม่พบเลขบัญชี · ยอดเงิน"} ${formatMoney(row.amount)} บาท`
    );
  });
  if (!rows.length) blocks.push("ไม่มีรายการในวันที่เลือก");
  // Keep complete rows together; LINE text messages allow at most 5,000 UTF-16 units.
  const texts: string[] = [];
  let current = header;
  for (const block of blocks) {
    if (current.length + block.length + 2 > 4400) {
      texts.push(current);
      current = `สรุปรายการจ่าย ${day}/${month}/${String(year + 543).slice(-2)} (ต่อ)\n\n${block}`;
    } else current += "\n\n" + block;
  }
  texts.push(current);
  return {
    date,
    count: rows.length,
    total: total.toFixed(2),
    paidCount,
    paidTotal: paidTotal.toFixed(2),
    unpaidCount: rows.length - paidCount,
    unpaidTotal: total.minus(paidTotal).toFixed(2),
    messages: texts.map((text, i) => ({
      type: "text" as const,
      text: texts.length > 1 ? `(${i + 1}/${texts.length})\n${text}` : text,
    })),
  };
}
