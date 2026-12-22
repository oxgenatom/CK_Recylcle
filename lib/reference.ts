import { z } from "zod";

export const receiptReferencePrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(
    /^[A-Za-z0-9ก-๙]+(?:[-_][A-Za-z0-9ก-๙]+)*$/,
    "ใช้ตัวอักษรไทย อังกฤษ ตัวเลข ขีดกลางหรือขีดล่าง โดยเริ่มและจบด้วยตัวอักษรหรือตัวเลข",
  );

export function receiptReference(
  date: string,
  sequence: number,
  prefix = "CK",
) {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 99999)
    throw new Error("เลขบิลประจำวันเกินขอบเขต 01–99999");
  const normalized = receiptReferencePrefixSchema.parse(prefix);
  return `${normalized}-${date.replaceAll("-", "")}-${String(sequence).padStart(2, "0")}`;
}
