import { z } from "zod";
import { actor, HttpError, mutationGuard } from "@/lib/auth";
import {
  getReceiptPrintSettings,
  saveReceiptPrintSettings,
} from "@/lib/receipt-print-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
async function handle(request: Request) {
  try {
    const a = await actor();
    if (request.method === "GET")
      return Response.json(
        { ...(await getReceiptPrintSettings(a)), canEdit: a.role === "admin" },
        { headers },
      );
    mutationGuard(request);
    if (a.role !== "admin")
      throw new HttpError(403, "เฉพาะแอดมินที่แก้ไขรูปแบบบิลได้");
    const text = await request.text();
    if (text.length > 20000) throw new HttpError(413, "ข้อมูลใหญ่เกินไป");
    const input = z
      .object({
        settings: z.unknown(),
        version: z.number().int().nonnegative(),
      })
      .strict()
      .parse(JSON.parse(text));
    return Response.json(
      {
        ...(await saveReceiptPrintSettings(a, input.settings, input.version)),
        canEdit: true,
      },
      { headers },
    );
  } catch (error) {
    if (error instanceof HttpError)
      return Response.json(
        { error: error.message },
        { status: error.status, headers },
      );
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json(
        { error: "ข้อมูลตั้งค่าบิลไม่ถูกต้อง กรุณาตรวจข้อความและรูปแบบกระดาษ" },
        { status: 400, headers },
      );
    return Response.json(
      { error: "โหลดหรือบันทึกการตั้งค่าบิลไม่สำเร็จ กรุณาลองใหม่" },
      { status: 503, headers },
    );
  }
}
export { handle as GET, handle as PUT };
