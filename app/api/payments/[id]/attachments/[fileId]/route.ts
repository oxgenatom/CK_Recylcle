import { actor } from "@/lib/auth";
import { PaymentService } from "@/lib/payments/service";
import { paymentError, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string; fileId: string }> },
) {
  try {
    const a = await actor(),
      { id, fileId } = await ctx.params;
    const result = await new PaymentService().download(a, id, fileId);
    return new Response(new Uint8Array(result.bytes), {
      headers: {
        ...privateHeaders,
        "Content-Type": result.attachment.mime,
        "Content-Disposition": `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(result.attachment.name)}`,
        "Content-Length": String(result.bytes.length),
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (e) {
    return paymentError(e);
  }
}
