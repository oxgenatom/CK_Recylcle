import "server-only";
import Decimal from "decimal.js";
import { catalogConfig } from "./config";
import { SandboxTransport } from "./transport";
import { externalDocumentId, purchaseReadback } from "./core";
import { reserve } from "./budget";
import type { LineEnvironment } from "../payments/line";

export type SlipTarget = {
  documentId: string;
  flowId: string;
  flowNumber: string;
  amount: string;
  supplierId: string;
  date: string;
  filename: string;
  mime: string;
  bytes: Buffer;
};
export type SlipUploadResult = {
  kind: "uploaded" | "retry" | "failed" | "uncertain";
  code: string;
  attachmentId?: string;
};
export class SlipTargetMismatch extends Error {}
export async function prepareFlowSlip(
  target: SlipTarget,
  env: LineEnvironment = process.env,
  options: {
    fetcher?: typeof fetch;
    beforeRequest?: () => Promise<unknown>;
  } = {},
) {
  if (
    env.FLOW_MODE !== "live" ||
    env.FLOW_PAYMENT_SLIP_UPLOAD_ENABLED !== "true"
  )
    throw new Error("flow_slip_upload_disabled");
  if (
    !/^[1-9]\d*$/.test(target.flowId) ||
    !target.filename ||
    !/^CK-[A-Za-z0-9_-]+\.(pdf|png|jpg)$/.test(target.filename)
  )
    throw new SlipTargetMismatch("invalid_slip_target");
  const config = catalogConfig(env),
    fetcher = options.fetcher || fetch;
  const budget = async () => {
    await (options.beforeRequest || reserve)();
  };
  const reader = new SandboxTransport({
    ...config,
    receiptReadOnly: true,
    fetcher,
    beforeRequest: budget,
  });
  const raw = await reader.get("/purchases/" + target.flowId);
  const { data } = purchaseReadback(raw, target.flowId);
  if (
    data.documentSerial !== target.flowNumber ||
    data.externalDocumentId !== externalDocumentId(target.documentId) ||
    String(data.contactId) !== target.supplierId ||
    String(data.publishedOn).slice(0, 10) !== target.date ||
    !new Decimal(data.grandTotal).equals(target.amount) ||
    data.isDelete === true ||
    data.isDelete === "true" ||
    ![
      "awaiting",
      "approved",
      "paid",
      "partialpaid",
      "partial-paid",
      "partiallypaid",
    ].includes(String(data.statusString).toLowerCase())
  )
    throw new SlipTargetMismatch("flow_source_mismatch");
  const token = await reader.token();
  // Reserve before handing control back to the worker, which durably marks the single POST attempt.
  await budget();
  return async (): Promise<SlipUploadResult> => {
    try {
      const response = await fetcher(
        config.baseUrl + "/purchases/" + target.flowId + "/attachment/base64",
        {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            files: [
              {
                fileName: target.filename,
                base64Data: target.bytes.toString("base64"),
              },
            ],
          }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if ([401, 429].includes(response.status))
        return {
          kind: "retry",
          code: "flow_attachment_http_" + response.status,
        };
      if (response.status >= 500)
        return {
          kind: "uncertain",
          code: "flow_attachment_http_" + response.status,
        };
      if (!response.ok)
        return {
          kind: "failed",
          code: "flow_attachment_http_" + response.status,
        };
      const body = await response.json();
      if (body?.status === false)
        return { kind: "failed", code: "flow_attachment_rejected" };
      const row =
        Array.isArray(body?.data) && body.data.length === 1
          ? body.data[0]
          : null;
      if (
        body?.status !== true ||
        !row ||
        !/^[1-9]\d*$/.test(String(row.attachmentId))
      )
        return {
          kind: "uncertain",
          code: "flow_attachment_response_unverified",
        };
      return {
        kind: "uploaded",
        code: "uploaded",
        attachmentId: String(row.attachmentId),
      };
    } catch {
      return { kind: "uncertain", code: "flow_attachment_network_or_timeout" };
    }
  };
}
