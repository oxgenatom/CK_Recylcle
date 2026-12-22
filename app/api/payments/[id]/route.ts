import { actor } from "@/lib/auth";
import { PaymentService } from "@/lib/payments/service";
import { paymentError, paymentJson, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_req: Request, ctx: Context) {
  try {
    const a = await actor(),
      { id } = await ctx.params;
    return Response.json(await new PaymentService().detail(a, id), {
      headers: privateHeaders,
    });
  } catch (e) {
    return paymentError(e);
  }
}
export async function PATCH(req: Request, ctx: Context) {
  try {
    const a = await actor(),
      { id } = await ctx.params;
    return Response.json(
      await new PaymentService().update(a, id, await paymentJson(req)),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
