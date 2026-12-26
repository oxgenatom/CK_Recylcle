import { z } from "zod";
import { actor } from "@/lib/auth";
import { BillCorrectionService } from "@/lib/payments/bill-correction";
import { paymentError, paymentJson, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Context) {
  try {
    const a = await actor(),
      { id } = await ctx.params;
    z.uuid().parse(id);
    return Response.json(await new BillCorrectionService().view(a, id), {
      headers: privateHeaders,
    });
  } catch (e) {
    return paymentError(e);
  }
}
export async function POST(req: Request, ctx: Context) {
  try {
    const a = await actor(),
      { id } = await ctx.params;
    z.uuid().parse(id);
    return Response.json(
      await new BillCorrectionService().stage(a, id, await paymentJson(req)),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
export async function DELETE(req: Request, ctx: Context) {
  try {
    const a = await actor(),
      { id } = await ctx.params;
    z.uuid().parse(id);
    const body = z
      .object({ version: z.number().int().positive() })
      .strict()
      .parse(await paymentJson(req));
    return Response.json(
      await new BillCorrectionService().discard(a, id, body.version),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
