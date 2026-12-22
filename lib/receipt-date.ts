export const receiptDateFormats = ["iso", "thai-long"] as const;
export type ReceiptDateFormat = (typeof receiptDateFormats)[number];

const thaiMonths = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
];

export function formatReceiptDate(
  value: string,
  format: ReceiptDateFormat = "iso",
) {
  if (format !== "thai-long" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return value;
  // A bill stores a calendar date, not an instant in the device's time zone.
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  )
    return value;
  const [year, month, day] = value.split("-").map(Number);
  return `${day} ${thaiMonths[month - 1]} ${year + 543}`;
}
