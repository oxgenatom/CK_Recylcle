import { createHash } from "node:crypto";
import { HttpError } from "../http-error";
export const MAX_PAYMENT_FILE_BYTES = 4 * 1024 * 1024;
export function inspectPaymentFile(bytes: Uint8Array, name: string) {
  if (!bytes.length || bytes.length > MAX_PAYMENT_FILE_BYTES)
    throw new HttpError(413, "ไฟล์ต้องมีขนาดมากกว่า 0 และไม่เกิน 4 MB");
  const b = Buffer.from(bytes);
  let mime: string;
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    mime = "image/png";
  else if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255)
    mime = "image/jpeg";
  else if (b.length >= 5 && b.subarray(0, 5).toString("ascii") === "%PDF-")
    mime = "application/pdf";
  else
    throw new HttpError(
      400,
      "รองรับเฉพาะไฟล์ JPEG, PNG หรือ PDF ที่มีรูปแบบถูกต้อง",
    );
  return {
    bytes: b,
    mime,
    name:
      name.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 180) || "attachment",
    size: b.length,
    sha256: createHash("sha256").update(b).digest("hex"),
  };
}
