import { actor, HttpError, mutationGuard } from "@/lib/auth";
import { fetchCompanyHeader } from "@/lib/flowaccount/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
export async function POST(request: Request) {
  try {
    const a = await actor();
    if (a.role !== "admin")
      throw new HttpError(403, "เฉพาะแอดมินที่นำเข้าข้อมูลหัวบิลได้");
    mutationGuard(request);
    return Response.json(await fetchCompanyHeader(a.company), { headers });
  } catch (error) {
    if (error instanceof HttpError) {
      const fields = (error as HttpError & { invalidFields?: string[] })
        .invalidFields;
      return Response.json(
        { error: error.message, ...(fields ? { invalidFields: fields } : {}) },
        { status: error.status, headers },
      );
    }
    return Response.json(
      { error: "ดึงข้อมูลบริษัทไม่สำเร็จ กรุณาลองใหม่" },
      { status: 503, headers },
    );
  }
}
