import { actor } from "@/lib/auth";
import { PaymentService } from "@/lib/payments/service";
import { paymentError, paymentJson, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const a = await actor(),
      u = new URL(req.url);
    return Response.json(
      await new PaymentService().list(a, {
        scope: u.searchParams.get("scope") || undefined,
        status: u.searchParams.get("status") || undefined,
        q: u.searchParams.get("q") || undefined,
        cursor: u.searchParams.get("cursor") || undefined,
      }),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
export async function POST(req: Request) {
  try {
    const a = await actor();
    const result = await new PaymentService().create(
      a,
      await paymentJson(req),
      req.headers.get("Idempotency-Key") || undefined,
    );
    return Response.json(result, { status: 201, headers: privateHeaders });
  } catch (e) {
    return paymentError(e);
  }
}
