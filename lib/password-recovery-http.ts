import "server-only";
import { HttpError } from "./http-error";
import { limitedBody } from "./limited-body";
import { z } from "zod";

export const recoveryHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function recoveryJson(req: Request) {
  const canonical = new URL(process.env.NEXTAUTH_URL || req.url);
  if (req.headers.get("origin") !== canonical.origin)
    throw new HttpError(403, "Origin ไม่ถูกต้อง");
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    throw new HttpError(415, "ต้องส่ง JSON");
  return JSON.parse(new TextDecoder().decode(await limitedBody(req, 4096)));
}

export function recoveryIp(req: Request) {
  // Vercel overwrites this header at its trusted edge. Ignore user-supplied forwarding headers
  // on other hosts; their shared fallback budget is conservative until a trusted proxy is configured.
  return process.env.VERCEL === "1"
    ? (req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown").slice(0, 200)
    : "local";
}

export function recoveryError(error: unknown) {
  const status = error instanceof HttpError ? error.status : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 503;
  return Response.json({ error: error instanceof HttpError ? error.message : status === 400
    ? "ข้อมูลไม่ถูกต้อง กรุณาตรวจข้อมูลที่กรอก"
    : "ระบบกู้รหัสผ่านยังไม่พร้อม กรุณาติดต่อผู้ดูแลหรือลองใหม่ภายหลัง" },
    { status, headers: { ...recoveryHeaders, ...(status === 429 ? { "Retry-After": "900" } : {}) } });
}
