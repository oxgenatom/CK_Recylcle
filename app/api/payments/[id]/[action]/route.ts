import { actor } from "@/lib/auth";
import { PaymentService } from "@/lib/payments/service";
import { paymentError, paymentJson, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string; action: string }> },
) {
  try {
    const a = await actor(),
      { id, action } = await ctx.params;
    const service = new PaymentService(),
      body = await paymentJson(req),
      key = req.headers.get("Idempotency-Key") || undefined;
    return Response.json(
      action === "submit"
        ? await service.submit(a, id, body, key)
        : await service.transition(a, id, action, body, key),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
