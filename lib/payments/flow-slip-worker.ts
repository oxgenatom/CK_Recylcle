import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import { loadCompanyFlowEnvironment } from "../company-flow";
import { reserve } from "../flowaccount/budget";
import "server-only";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { paymentLineScope, type LineEnvironment } from "./line";
import { inspectPaymentFile } from "./storage";
import {
  prepareFlowSlip,
  SlipTargetMismatch,
  type SlipTarget,
  type SlipUploadResult,
} from "../flowaccount/payment-slip";

export async function runFlowSlipBatch(
  pool: Pool,
  options: {
    env?: LineEnvironment;
    now?: () => Date;
    limit?: number;
    prepare?: (target: SlipTarget) => Promise<() => Promise<SlipUploadResult>>;
  } = {},
) {
  const source = options.env || process.env;
  const env = source.APP_COMPANY_ID ? await loadCompanyFlowScope(source.APP_COMPANY_ID,source,pool) : source,
    now = options.now || (() => new Date());
  if (
    !env.APP_COMPANY_ID ||
    env.FLOW_PAYMENT_SLIP_UPLOAD_ENABLED !== "true" ||
    (env.FLOW_MODE !== "live" && !options.prepare)
  )
    return { processed: 0, disabled: true };
  const scope = paymentLineScope(env),
    params = [env.APP_COMPANY_ID, scope.mode, scope.environment];
  // A crash after marking a POST attempt must never cause an automatic duplicate upload.
  await pool.query(
    "UPDATE payment_slip_sync_jobs SET state='uncertain',error_code='upload_interrupted_check_flowaccount',lease_token=NULL,lease_until=NULL WHERE company_id=$1 AND mode=$2 AND environment=$3 AND state='sending' AND lease_until<$4",
    [...params, now()],
  );
  let processed = 0;
  for (let i = 0; i < Math.min(options.limit || 2, 5); i++) {
    const lease = randomUUID();
    const job = (
      await pool.query(
        `WITH candidate AS (SELECT payment_id FROM payment_slip_sync_jobs WHERE company_id=$1 AND mode=$2 AND environment=$3
      AND ((state IN ('queued','retry') AND next_attempt_at<=$4) OR (state='preparing' AND lease_until<$4)) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE payment_slip_sync_jobs SET state='preparing',lease_token=$5,lease_until=$4::timestamptz+interval '90 seconds',attempts=attempts+1 WHERE payment_id IN(SELECT payment_id FROM candidate) RETURNING *`,
        [...params, now(), lease],
      )
    ).rows[0];
    if (!job) break;
    const finish = (
      state: string,
      code: string,
      attachmentId: string | null = null,
    ) =>
      pool.query(
        "UPDATE payment_slip_sync_jobs SET state=$1,error_code=$2,upstream_attachment_id=COALESCE($3,upstream_attachment_id),uploaded_at=CASE WHEN $1='uploaded' THEN $4 ELSE uploaded_at END,next_attempt_at=$4::timestamptz+interval '60 seconds',lease_token=NULL,lease_until=NULL WHERE payment_id=$5 AND lease_token=$6",
        [state, code, attachmentId, now(), job.payment_id, lease],
      );
    let posting = false;
    try {
      if (job.attempts > 12) {
        await finish("failed", "flow_slip_attempt_limit");
        processed++;
        continue;
      }
      const row = (
        await pool.query(
          `SELECT a.content,a.original_name,a.mime,a.sha256,p.amount::text,d.body
        FROM payment_requests p JOIN payment_attachments a ON a.id=$2 AND a.payment_id=p.id AND a.company_id=p.company_id AND a.type='slip'
        JOIN receiving_documents d ON d.id=p.source_document_id AND d.company_id=p.company_id AND d.mode=p.mode
        WHERE p.id=$1 AND p.company_id=$3 AND p.mode=$4 AND p.environment=$5 AND p.status='paid' AND p.slip_attachment_id=a.id AND d.id=$6
          AND d.status='synced' AND COALESCE(d.flow_document_status,'active')='active' AND d.flow_id=$7 AND d.flow_number=$8 AND d.total=p.amount
          AND COALESCE(d.body->>'catalogEnvironment',CASE WHEN d.mode='mock' THEN 'mock' ELSE 'sandbox' END)=p.environment`,
          [
            job.payment_id,
            job.attachment_id,
            ...params,
            job.document_id,
            job.target_flow_id,
            job.target_flow_number,
          ],
        )
      ).rows[0];
      if (!row) {
        await finish("blocked", "confirmed_slip_or_source_changed");
        processed++;
        continue;
      }
      const file = inspectPaymentFile(
        Buffer.from(row.content),
        row.original_name,
      );
      if (file.sha256 !== row.sha256 || file.mime !== row.mime)
        throw new SlipTargetMismatch("slip_file_mismatch");
      const target: SlipTarget = {
        documentId: job.document_id,
        flowId: job.target_flow_id,
        flowNumber: job.target_flow_number,
        amount: row.amount,
        supplierId: String(row.body.supplierId),
        date: row.body.date,
        filename: job.filename,
        mime: file.mime,
        bytes: file.bytes,
      };
      const flowEnv=options.prepare?undefined:await loadCompanyFlowEnvironment(job.company_id,env,pool);
      if(flowEnv&&flowEnv.FLOW_ENVIRONMENT!==job.environment)throw new SlipTargetMismatch('flow_environment_changed');
      const upload = await (options.prepare
        ? options.prepare(target)
        : prepareFlowSlip(target, flowEnv!,{beforeRequest:()=>reserve(job.company_id)}));
      const mark = (queryable: Pick<Pool,"query">) => queryable.query(
        `UPDATE payment_slip_sync_jobs j SET state='sending',network_started_at=$3 WHERE j.payment_id=$1 AND j.lease_token=$2 AND j.lease_until>$3 AND j.state='preparing'
        AND EXISTS(SELECT 1 FROM payment_requests p JOIN receiving_documents d ON d.id=p.source_document_id WHERE p.id=j.payment_id AND p.company_id=j.company_id AND p.mode=j.mode AND p.environment=j.environment AND p.status='paid' AND p.slip_attachment_id=j.attachment_id AND d.id=j.document_id AND d.flow_id=j.target_flow_id AND d.flow_number=j.target_flow_number AND d.status='synced' AND COALESCE(d.flow_document_status,'active')='active' AND d.total=p.amount) RETURNING j.payment_id`,
        [job.payment_id, lease, now()],
      );
      let marked;
      if(env.CK_MULTI_TENANT_ENABLED==='true') {
        const c=await pool.connect();
        try {
          await c.query('BEGIN');
          await c.query('SELECT id FROM companies WHERE id=$1 FOR SHARE',[job.company_id]);
          const current=await loadCompanyFlowScope(job.company_id,source,c);
          if(current.FLOW_ENVIRONMENT!==job.environment)throw new SlipTargetMismatch('flow_environment_changed');
          marked=await mark(c);
          await c.query('COMMIT');
        }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
      }else marked=await mark(pool);
      if (!marked.rowCount) {
        await finish("blocked", "slip_lease_or_source_changed");
        processed++;
        continue;
      }
      posting = true;
      const result = await upload();
      await finish(result.kind, result.code, result.attachmentId || null);
      processed++;
    } catch (e) {
      await finish(
        posting
          ? "uncertain"
          : e instanceof SlipTargetMismatch
            ? "blocked"
            : "retry",
        posting
          ? "flow_attachment_result_unknown"
          : e instanceof SlipTargetMismatch
            ? e.message
            : "flow_slip_prepare_failed",
      );
      processed++;
    }
  }
  return { processed, disabled: false };
}
