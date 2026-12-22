export function receiptReference(date: string, sequence: number) {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 99999)
    throw new Error("เลขบิลประจำวันเกินขอบเขต 01–99999");
  return `CK-${date.replaceAll("-", "")}-${String(sequence).padStart(2, "0")}`;
}
