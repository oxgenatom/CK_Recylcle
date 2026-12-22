import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Payment } from "./model";

export async function queuePaymentNotification(
  c: Pick<PoolClient, "query">,
  company: string,
  scope: { mode: string; environment: string },
  payment: Payment,
  event: string,
) {
  const settings = await c.query(
    "SELECT enabled,approved_group_id,config_version,per_payment_enabled FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
    [company, scope.mode, scope.environment],
  );
  const cfg = settings.rows[0],
    enabled = cfg?.enabled && cfg.approved_group_id && cfg.per_payment_enabled !== false;
  const source = payment.sourceDocumentId
    ? (
        await c.query(
          "SELECT body->>'reference' AS reference,flow_number FROM receiving_documents WHERE id=$1 AND company_id=$2 AND mode=$3 AND COALESCE(body->>'catalogEnvironment',CASE WHEN mode='mock' THEN 'mock' ELSE 'sandbox' END)=$4",
          [payment.sourceDocumentId, company, scope.mode, scope.environment],
        )
      ).rows[0]
    : null;
  const payload = {
    sourceReference: payment.sourceReference || source?.reference || undefined,
    sourceFlowNumber: source?.flow_number || undefined,
    id: payment.id,
    paymentNo: payment.paymentNo,
    recipientName: payment.recipientName,
    bankName: payment.bankName,
    accountNumber: payment.accountNumber,
    amount: payment.amount,
    paidAt: payment.paidAt,
    paidBy: payment.paidBy,
  };
  await c.query(
    "INSERT INTO payment_outbox(id,payment_id,company_id,mode,environment,payment_version,event_type,retry_key,payload,destination,config_version,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    [
      randomUUID(),
      payment.id,
      company,
      scope.mode,
      scope.environment,
      payment.version,
      event,
      randomUUID(),
      JSON.stringify(payload),
      enabled ? cfg.approved_group_id : null,
      cfg?.config_version || 0,
      enabled ? "queued" : "disabled",
    ],
  );
}
