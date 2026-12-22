import { limitedBody } from "../limited-body";
export { limitedBody } from "../limited-body";
import { multiTenantEnabled,companyHeader } from "../tenancy-config";
import "server-only";
import { z } from "zod";
import { HttpError, mutationGuard } from "../auth";
import { MAX_PAYMENT_FILE_BYTES } from "./storage";
export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
export function paymentError(e: unknown) {
  const status =
    e instanceof HttpError
      ? e.status
      : e instanceof z.ZodError || e instanceof SyntaxError
        ? 400
        : 503;
  return Response.json(
    {
      error:
        e instanceof HttpError
          ? e.message
          : e instanceof z.ZodError
            ? "ข้อมูลไม่ถูกต้อง: " +
              e.issues
                .map((i) => i.message)
                .slice(0, 3)
                .join(", ")
            : status === 400
              ? "ข้อมูล JSON ไม่ถูกต้อง"
              : "บริการไม่พร้อม กรุณาลองใหม่",
    },
    { status, headers: privateHeaders },
  );
}
export async function paymentJson(req: Request) {
  mutationGuard(req);
  const bytes = await limitedBody(req, 16 * 1024);
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function paymentUpload(req: Request) {
  if(multiTenantEnabled()&&!req.headers.get(companyHeader))throw new HttpError(409,"กรุณาเปิดหน้าใหม่เพื่อยืนยันบริษัทก่อนอัปโหลด");
  if (
    req.headers.get("origin") !==
    new URL(process.env.NEXTAUTH_URL || req.url).origin
  )
    throw new HttpError(403, "Origin ไม่ถูกต้อง");
  const type = req.headers.get("content-type") || "";
  if (!type.startsWith("multipart/form-data;"))
    throw new HttpError(415, "ต้องส่ง multipart/form-data");
  const bytes = await limitedBody(req, MAX_PAYMENT_FILE_BYTES + 64 * 1024);
  let data: FormData;
  try {
    data = await new Response(bytes, {
      headers: { "Content-Type": type },
    }).formData();
  } catch {
    throw new HttpError(400, "รูปแบบไฟล์ไม่ถูกต้อง");
  }
  const file = data.get("file"),
    kind = data.get("type");
  if (
    !(file instanceof File) ||
    typeof kind !== "string" ||
    data.getAll("file").length !== 1
  )
    throw new HttpError(400, "ต้องระบุไฟล์หนึ่งไฟล์และประเภทเอกสาร");
  return {
    type: kind,
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}
