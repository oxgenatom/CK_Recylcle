import { createHmac, timingSafeEqual } from "node:crypto";

export type LineSnapshot = {
  paymentNo: string;
  sourceReference?: string;
  sourceFlowNumber?: string;
  recipientName: string;
  bankName: string;
  accountNumber: string;
  amount: string;
  paidAt?: string;
  paidBy?: string;
};
export type LineEnvironment = Record<string, string | undefined>;
export function paymentLineScope(env: LineEnvironment = process.env) {
  const mode = env.FLOW_MODE === "live" ? "live" : "mock";
  return {
    mode,
    environment:
      mode === "mock"
        ? "mock"
        : env.FLOW_ENVIRONMENT === "production"
          ? "production"
          : "sandbox",
  };
}
export function lineReadiness(env: LineEnvironment = process.env) {
  let origin: string | null = null;
  try {
    const u = new URL(env.APP_BASE_URL || "");
    if (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      u.pathname === "/" &&
      !u.search &&
      !u.hash
    )
      origin = u.origin;
  } catch {}
  const channelConfigured = Boolean(
    env.LINE_CHANNEL_ACCESS_TOKEN?.trim() && env.LINE_CHANNEL_SECRET?.trim(),
  );
  const workerConfigured = env.PAYMENT_LINE_WORKER_ENABLED === "true";
  const missingEnv = [
    !env.LINE_CHANNEL_ACCESS_TOKEN?.trim() && "LINE_CHANNEL_ACCESS_TOKEN",
    !env.LINE_CHANNEL_SECRET?.trim() && "LINE_CHANNEL_SECRET",
    !origin && "APP_BASE_URL (HTTPS origin)",
    !workerConfigured && "PAYMENT_LINE_WORKER_ENABLED=true",
  ].filter(Boolean) as string[];
  return {
    channelConfigured,
    webhookConfigured: Boolean(origin && env.LINE_CHANNEL_SECRET?.trim()),
    workerConfigured,
    webhookUrl: origin ? origin + "/api/line/webhook" + (env.CK_LINE_WEBHOOK_COMPANY?"?company="+encodeURIComponent(env.CK_LINE_WEBHOOK_COMPANY):"") : null,
    missingEnv,
    origin,
  };
}
export function verifyLineSignature(
  body: string,
  signature: string | null,
  secret: string,
) {
  if (!secret || !signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
    return false;
  const expected = createHmac("sha256", secret).update(body, "utf8").digest();
  const received = Buffer.from(signature, "base64");
  return (
    expected.length === received.length && timingSafeEqual(expected, received)
  );
}
export function buildPaymentLineMessage(
  paymentId: string,
  snapshot: LineSnapshot,
  event: string,
  origin: string,
) {
  if (!/^[0-9a-f-]{36}$/i.test(paymentId))
    throw new Error("invalid_payment_id");
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password)
    throw new Error("invalid_app_origin");
  if (!/^\d{1,16}\.\d{2}$/.test(snapshot.amount))
    throw new Error("invalid_payment_amount");
  const paid = event === "paid",
    detail = base.origin + "/payments/" + paymentId;
  const text = (value: string, extra: Record<string, unknown> = {}) => ({
    type: "text",
    text: value.slice(0, 500) || "—",
    wrap: true,
    ...extra,
  });
  return {
    type: "flex",
    altText:
      `${paid ? "โอนแล้ว" : "รอโอน"} ${snapshot.paymentNo} ${snapshot.amount} บาท`.slice(
        0,
        400,
      ),
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          text(paid ? "✓ ยืนยันการโอนแล้ว" : "รายการจ่ายเงินใหม่ • รอโอน", {
            weight: "bold",
          }),
          text(snapshot.paymentNo),
          ...(snapshot.sourceReference
            ? [text("อ้างอิงบิลรับซื้อ: " + snapshot.sourceReference)]
            : []),
          ...(snapshot.sourceFlowNumber
            ? [text("เอกสาร FlowAccount: " + snapshot.sourceFlowNumber)]
            : []),
          text(snapshot.amount + " บาท", { size: "xl", weight: "bold" }),
          text("ผู้รับ: " + snapshot.recipientName),
          text("ธนาคาร: " + snapshot.bankName),
          text("บัญชี: ••••" + snapshot.accountNumber.slice(-4)),
          ...(paid
            ? [
                text("เวลาโอน: " + (snapshot.paidAt || "—")),
                text("ยืนยันโดย: " + (snapshot.paidBy || "แอดมิน")),
              ]
            : []),
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          ...(!paid && /^\d{6,20}$/.test(snapshot.accountNumber)
            ? [
                {
                  type: "button",
                  action: {
                    type: "clipboard",
                    label: "คัดลอกเลขบัญชี",
                    clipboardText: snapshot.accountNumber,
                  },
                },
              ]
            : []),
          {
            type: "button",
            action: { type: "uri", label: "ดูรายการและเอกสาร", uri: detail },
          },
          ...(!paid
            ? [
                {
                  type: "button",
                  style: "primary",
                  action: {
                    type: "uri",
                    label: "แจ้งโอนแล้ว",
                    uri: detail + "?action=confirm",
                  },
                },
              ]
            : []),
        ],
      },
    },
  };
}
export type PushResult = {
  kind: "accepted" | "retry" | "failed";
  code: string;
};
function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([key, item]) => [key, canonicalJsonValue(item)]),
    );
  return value;
}
export async function pushPaymentLine(
  to: string,
  message: unknown,
  retryKey: string,
  token: string,
  fetcher: typeof fetch = fetch,
): Promise<PushResult> {
  try {
    // PostgreSQL jsonb normalizes object key order; canonicalize every send, including the first.
    const response = await fetcher("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        "X-Line-Retry-Key": retryKey,
      },
      body: JSON.stringify(canonicalJsonValue({ to, messages: [message] })),
      signal: AbortSignal.timeout(15000),
    });
    if (
      response.ok ||
      (response.status === 409 &&
        response.headers.has("x-line-accepted-request-id"))
    )
      return { kind: "accepted", code: "accepted" };
    return {
      kind:
        response.status === 429 || response.status >= 500 ? "retry" : "failed",
      code: "line_http_" + response.status,
    };
  } catch {
    return { kind: "retry", code: "line_network_or_timeout" };
  }
}
export function retryDelayMs(attempt: number) {
  return Math.min(
    60 * 60 * 1000,
    30000 * 2 ** Math.min(Math.max(attempt - 1, 0), 7),
  );
}
