import { PasswordRecoveryService, recoveryMessage } from "@/lib/password-recovery";
import { sendRecoveryMail } from "@/lib/password-reset-mail";
import { loadSystemMailConfig } from "@/lib/system-mail-settings";
import { recoveryJson, recoveryIp, recoveryHeaders, recoveryError } from "@/lib/password-recovery-http";
import { db } from "@/lib/db";
import { verifyRuntimeTarget } from "@/lib/staging";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: Request) {
  const started = Date.now();
  try {
    const input = await recoveryJson(req);
    await verifyRuntimeTarget(db());
    const config = await loadSystemMailConfig();
    await new PasswordRecoveryService(db(),mail=>sendRecoveryMail(mail,undefined,config)).request(input, recoveryIp(req), config);
    return Response.json({ message: recoveryMessage }, { status: 202, headers: recoveryHeaders });
  } catch (error) {
    return recoveryError(error);
  } finally {
    // Same response budget for unknown users, throttled identifiers and email delivery.
    // The sender has a shorter timeout, so routine mail latency doesn't reveal account existence.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 9000 - (Date.now() - started))));
  }
}
