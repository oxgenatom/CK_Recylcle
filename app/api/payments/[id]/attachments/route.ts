import { actor } from "@/lib/auth";
import { PaymentService } from "@/lib/payments/service";
import {
  paymentError,
  paymentUpload,
  privateHeaders,
} from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const a = await actor(),
      { id } = await ctx.params;
    const file = await paymentUpload(req);
    return Response.json(
      await new PaymentService().upload(
        a,
        id,
        file.type,
        file.name,
        file.bytes,
      ),
      { status: 201, headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
