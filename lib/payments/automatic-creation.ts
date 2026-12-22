import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import "server-only";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import type { Pool } from "pg";
import { paymentInput } from "./model";
import { mapPayment } from "./service";
import { queuePaymentNotification } from "./notification-outbox";
import { paymentLineScope, type LineEnvironment } from "./line";

/** Process only durable jobs captured by a new successful FlowAccount transition; no upstream calls. */
export async function runAutomaticPaymentCreation(
  pool: Pool,
  options: { env?: LineEnvironment; limit?: number } = {},
) {
  const source = options.env || process.env;
  const env = source.APP_COMPANY_ID ? await loadCompanyFlowScope(source.APP_COMPANY_ID,source,pool) : source;
  if (!env.APP_COMPANY_ID) return { processed: 0, created: 0, blocked: 0 };
  const scope = paymentLineScope(env),
    company = env.APP_COMPANY_ID;
  let processed = 0,
    created = 0,
    blocked = 0;
  for (let i = 0; i < Math.min(options.limit || 10, 50); i++) {
    const c = await pool.connect();
    let documentId: string | undefined;
    try {
      await c.query("BEGIN");
      const job = (
        await c.query(
          `SELECT j.document_id FROM payment_creation_jobs j
        JOIN receiving_documents d ON d.id=j.document_id AND d.company_id=j.company_id AND d.mode=j.mode
        WHERE j.company_id=$1 AND j.mode=$2 AND j.environment=$3 AND j.state='queued' AND j.next_attempt_at<=now()
        ORDER BY j.created_at FOR UPDATE OF d,j SKIP LOCKED LIMIT 1`,
          [company, scope.mode, scope.environment],
        )
      ).rows[0];
      if (!job) {
        await c.query("COMMIT");
        break;
      }
      documentId = job.document_id;
      const d = (
        await c.query(
          "SELECT * FROM receiving_documents WHERE id=$1 AND company_id=$2 AND mode=$3 AND COALESCE(body->>'catalogEnvironment',CASE WHEN mode='mock' THEN 'mock' ELSE 'sandbox' END)=$4",
          [documentId, company, scope.mode, scope.environment],
        )
      ).rows[0];
      const finish = async (
        state: string,
        code: string | null,
        paymentId: string | null = null,
      ) => {
        await c.query(
          "UPDATE payment_creation_jobs SET state=$2,error_code=$3,payment_id=$4,attempts=attempts+1,finished_at=now() WHERE document_id=$1",
          [documentId, state, code, paymentId],
        );
      };
      if (
        !d ||
        d.status !== "synced" ||
        !d.flow_id ||
        !d.flow_number ||
        ![null, "active"].includes(d.flow_document_status)
      ) {
        await finish("blocked", "source_not_eligible");
        await c.query("COMMIT");
        processed++;
        blocked++;
        continue;
      }
      // Keep any existing manual request, including a cancelled one: do not undo a person's decision.
      const existing = (
        await c.query(
          "SELECT id FROM payment_requests WHERE source_document_id=$1 AND company_id=$2 AND mode=$3 AND environment=$4 ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
          [documentId, company, scope.mode, scope.environment],
        )
      ).rows[0];
      if (existing) {
        await finish("done", "existing_payment", existing.id);
        await c.query("COMMIT");
        processed++;
        continue;
      }
      const bank = d.body.bank;
      const reference = d.body.reference || d.flow_number || d.id;
      const input = paymentInput.safeParse({
        recipientName: bank?.accountName || "",
        bankName: bank?.name || "",
        accountNumber: String(bank?.accountNumber || "").trim(),
        amount: new Decimal(d.total).toFixed(2),
        description: "ชำระบิล " + reference,
      });
      if (!input.success) {
        await finish("blocked", "payment_details_incomplete");
        await c.query("COMMIT");
        processed++;
        blocked++;
        continue;
      }
      const b = input.data;
      const sequence = await c.query(
        "INSERT INTO payment_counters(company_id,mode,environment,last_number) VALUES($1,$2,$3,1) ON CONFLICT(company_id,mode,environment) DO UPDATE SET last_number=payment_counters.last_number+1 RETURNING last_number",
        [company, scope.mode, scope.environment],
      );
      const id = randomUUID(),
        no = "PAY-" + String(sequence.rows[0].last_number).padStart(8, "0");
      const snapshot = {
        sourceDocumentId: d.id,
        sourceVersion: d.version,
        sourceReference: reference,
        recipientName: b.recipientName,
        bankName: b.bankName,
        accountNumber: b.accountNumber,
        amount: b.amount,
        description: b.description,
      };
      const row = (
        await c.query(
          `INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,source_document_id,source_document_version,source_snapshot,status,version,submitted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending',2,now()) RETURNING *`,
          [
            id,
            company,
            scope.mode,
            scope.environment,
            no,
            b.recipientName,
            b.bankName,
            b.accountNumber,
            b.amount,
            b.description,
            d.created_by,
            d.id,
            d.version,
            JSON.stringify(snapshot),
          ],
        )
      ).rows[0];
      await c.query(
        "INSERT INTO payment_events(payment_id,company_id,actor,action,version,detail) VALUES($1,$2,'system:auto-payment','created',1,$3),($1,$2,'system:auto-payment','submit',2,$3)",
        [
          id,
          company,
          JSON.stringify({ sourceDocumentId: d.id, automatic: true }),
        ],
      );
      await queuePaymentNotification(
        c,
        company,
        scope,
        mapPayment(row),
        "submitted",
      );
      await c.query(
        "INSERT INTO audit_events(document_id,actor,action,detail) VALUES($1,'system:auto-payment','payment_auto_created',$2)",
        [d.id, JSON.stringify({ paymentId: id })],
      );
      await finish("done", null, id);
      await c.query("COMMIT");
      processed++;
      created++;
    } catch {
      await c.query("ROLLBACK");
      if (documentId)
        await c.query(
          "UPDATE payment_creation_jobs SET attempts=attempts+1,error_code='transient_creation_error',next_attempt_at=now()+interval '30 seconds' WHERE document_id=$1 AND state='queued'",
          [documentId],
        );
      break;
    } finally {
      c.release();
    }
  }
  return { processed, created, blocked };
}
