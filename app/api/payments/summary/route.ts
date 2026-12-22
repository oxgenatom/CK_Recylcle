import { actor } from "@/lib/auth";
import { z } from "zod";
import { DailySummaryService } from "@/lib/payments/summary-service";
import { paymentError, paymentJson, privateHeaders } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    return Response.json(
      await new DailySummaryService().preview(
        await actor(),
        new URL(req.url).searchParams.get("date") || "",
      ),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
export async function POST(req: Request) {
  try {
    const a = await actor();
    const b = z
      .object({ date: z.string(), digest: z.string() })
      .strict()
      .parse(await paymentJson(req));
    return Response.json(
      await new DailySummaryService().send(a, b.date, b.digest),
      { status: 202, headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
export async function PUT(req: Request) {
  try {
    const a = await actor();
    const b = z
      .object({ enabled: z.boolean(), sendTime: z.string() })
      .strict()
      .parse(await paymentJson(req));
    return Response.json(
      await new DailySummaryService().saveSchedule(a, b.enabled, b.sendTime),
      { headers: privateHeaders },
    );
  } catch (e) {
    return paymentError(e);
  }
}
