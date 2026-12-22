import { PasswordRecoveryService } from "@/lib/password-recovery";
import { recoveryJson, recoveryIp, recoveryHeaders, recoveryError } from "@/lib/password-recovery-http";
import { db } from "@/lib/db";
import { verifyRuntimeTarget } from "@/lib/staging";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: Request) {
  try {
    const input = await recoveryJson(req);
    if (!process.env.NEXTAUTH_SECRET) throw new Error("recovery_secret_missing");
    await verifyRuntimeTarget(db());
    await new PasswordRecoveryService().reset(input, recoveryIp(req), process.env.NEXTAUTH_SECRET);
    return Response.json({ ok: true }, { headers: recoveryHeaders });
  } catch (error) {
    return recoveryError(error);
  }
}
