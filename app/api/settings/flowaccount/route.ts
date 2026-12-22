import { z } from "zod";
import { actor, HttpError } from "@/lib/auth";
import { db } from "@/lib/db";
import { getCompanyFlowStatus, saveCompanyFlow } from "@/lib/company-flow";
import { multiTenantEnabled } from "@/lib/tenancy-config";
import { paymentJson, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const input = z
  .object({
    environment: z.enum(["sandbox", "production"]),
    clientId: z.string().trim().max(4096).optional(),
    clientSecret: z.string().trim().max(4096).optional(),
    allowSubmission: z.boolean(),
  })
  .strict();
async function handle(request: Request) {
  try {
    const a = await actor();
    if (a.role !== "admin") throw new HttpError(403, "เฉพาะผู้ดูแลบริษัท");
    if (!multiTenantEnabled())
      throw new HttpError(404, "ยังไม่เปิดระบบหลายบริษัท");
    if (request.method === "PUT") {
      const value = input.parse(await paymentJson(request));
      await saveCompanyFlow(a.id, { ...value, companyId: a.company });
    }
    return Response.json(await getCompanyFlowStatus(a.id, a.company, db()), {
      headers: privateHeaders,
    });
  } catch (error) {
    const status =
      error instanceof HttpError
        ? error.status
        : error instanceof z.ZodError || error instanceof SyntaxError
          ? 400
          : 503;
    return Response.json(
      {
        error:
          error instanceof HttpError
            ? error.message
            : status === 400
              ? "ข้อมูลไม่ถูกต้อง กรุณาตรวจ Client ID และ Client Secret"
              : "ไม่สามารถบันทึกหรือโหลดการตั้งค่าได้ กรุณาลองใหม่",
      },
      { status, headers: privateHeaders },
    );
  }
}
export const GET = handle;
export const PUT = handle;
