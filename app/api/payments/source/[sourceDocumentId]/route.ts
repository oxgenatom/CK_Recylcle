import { actor } from "@/lib/auth";
import { PaymentService } from "@/lib/payments/service";
import { paymentError, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ sourceDocumentId: string }> },
) {
  try {
    const a = await actor(),
      { sourceDocumentId } = await ctx.params;
    return Response.json(
      await new PaymentService().sourceDetail(a, sourceDocumentId),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
