import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import "server-only";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { loadLineEnvironment } from "./line-settings";
import {
  buildPaymentLineMessage,
  lineReadiness,
  paymentLineScope,
  pushPaymentLine,
  retryDelayMs,
  type LineEnvironment,
  type LineSnapshot,
} from "./line";

/** Call only from an explicitly started durable worker, never an unawaited request callback. */
export async function runPaymentLineBatch(
  pool: Pool,
  options: {
    env?: LineEnvironment;
    fetcher?: typeof fetch;
    now?: () => Date;
    limit?: number;
  } = {},
) {
  const source = options.env || process.env;
  const runtimeEnv = source.APP_COMPANY_ID ? await loadCompanyFlowScope(source.APP_COMPANY_ID,source,pool) : source;
  if (
    !runtimeEnv.APP_COMPANY_ID ||
    runtimeEnv.PAYMENT_LINE_WORKER_ENABLED !== "true" ||
    (!runtimeEnv.LINE_SETTINGS_ENCRYPTION_KEY &&
      lineReadiness(runtimeEnv).missingEnv.length)
  )
    return { processed: 0, disabled: true };
  const scope = paymentLineScope(runtimeEnv);
  const configParams = [
    runtimeEnv.APP_COMPANY_ID,
    scope.mode,
    scope.environment,
  ];
  const before = await pool.query(
    "SELECT config_version FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
    configParams,
  );
  const configVersion = Number(before.rows[0]?.config_version || 0);
  const env = await loadLineEnvironment(
    pool,
    runtimeEnv.APP_COMPANY_ID,
    runtimeEnv,
  );
  const after = await pool.query(
    "SELECT config_version FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
    configParams,
  );
  if(paymentLineScope(env).environment!==scope.environment)return {processed:0,disabled:false};
  if (Number(after.rows[0]?.config_version || 0) !== configVersion)
    return { processed: 0, disabled: false };
  const readiness = lineReadiness(env);
  if (readiness.missingEnv.length) return { processed: 0, disabled: true };
  const now = options.now || (() => new Date());
  let processed = 0;
  await pool.query(
    `UPDATE payment_outbox o SET state='suppressed',last_error_code='line_config_changed',lease_until=NULL,lease_token=NULL
    WHERE o.company_id=$2 AND o.mode=$3 AND o.environment=$4 AND (o.state IN ('queued','retry') OR (o.state='sending' AND o.lease_until < $1))
      AND NOT EXISTS (SELECT 1 FROM payment_line_settings s WHERE s.company_id=o.company_id AND s.mode=o.mode AND s.environment=o.environment
        AND s.enabled=true AND s.approved_group_id=o.destination AND s.config_version=o.config_version)`,
    [now(), env.APP_COMPANY_ID, scope.mode, scope.environment],
  );
  for (let index = 0; index < Math.min(options.limit || 10, 50); index++) {
    const lease = randomUUID();
    const claim = await pool.query(
      `WITH candidate AS (
      SELECT o.id FROM payment_outbox o
      JOIN payment_line_settings s ON s.company_id=o.company_id AND s.mode=o.mode AND s.environment=o.environment
      WHERE o.company_id=$3 AND o.mode=$4 AND o.environment=$5 AND s.config_version=$6 AND s.enabled=true AND s.approved_group_id=o.destination AND s.config_version=o.config_version
        AND ((o.state IN ('queued','retry') AND o.next_attempt_at <= $1) OR (o.state='sending' AND o.lease_until < $1))
      ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT 1
    ) UPDATE payment_outbox SET state='sending',lease_token=$2,lease_until=$1::timestamptz+interval '60 seconds',
      first_attempt_at=COALESCE(first_attempt_at,$1),attempts=attempts+1
      WHERE id IN (SELECT id FROM candidate) RETURNING *`,
      [
        now(),
        lease,
        env.APP_COMPANY_ID,
        scope.mode,
        scope.environment,
        configVersion,
      ],
    );
    const job = claim.rows[0];
    if (!job) break;
    const finish = (state: string, code: string, next: Date | null = null) =>
      pool.query(
        "UPDATE payment_outbox SET state=$1,last_error_code=$2,next_attempt_at=COALESCE($3,next_attempt_at),lease_until=NULL,lease_token=NULL,accepted_at=CASE WHEN $1='accepted' THEN $4 ELSE accepted_at END WHERE id=$5 AND lease_token=$6",
        [state, code, next, now(), job.id, lease],
      );
    try {
      const current = await pool.query(
        "SELECT status,version FROM payment_requests WHERE id=$1 AND company_id=$2 AND mode=$3 AND environment=$4",
        [job.payment_id, job.company_id, job.mode, job.environment],
      );
      if (
        !current.rowCount ||
        (job.event_type === "submitted" &&
          (current.rows[0].status !== "pending" ||
            current.rows[0].version !== job.payment_version))
      ) {
        await finish("suppressed", "stale_payment_event");
        processed++;
        continue;
      }
      // LINE retry keys are retained for 24h: stop before expiry rather than create a new key.
      if (
        now().getTime() - new Date(job.first_attempt_at).getTime() >
          23 * 60 * 60 * 1000 ||
        job.attempts > 12
      ) {
        await finish("failed", "retry_window_or_attempt_limit");
        processed++;
        continue;
      }
      if (!job.payload || !job.destination) {
        await finish("failed", "missing_immutable_payload");
        processed++;
        continue;
      }
      let message = job.payload._lineMessage;
      if (!message) {
        try {
          message = buildPaymentLineMessage(
            job.payment_id,
            job.payload as LineSnapshot,
            job.event_type,
            readiness.origin!,
          );
        } catch {
          await finish("failed", "invalid_immutable_payload");
          processed++;
          continue;
        }
        // Persist the exact first-send message so origin changes cannot alter a retry payload.
        const frozen = await pool.query(
          "UPDATE payment_outbox SET payload=jsonb_set(payload,'{_lineMessage}',$1::jsonb) WHERE id=$2 AND lease_token=$3 RETURNING id",
          [JSON.stringify(message), job.id, lease],
        );
        if (!frozen.rowCount) continue;
      }
      const authorized = await pool.query(
        "SELECT o.id FROM payment_outbox o JOIN payment_line_settings s ON s.company_id=o.company_id AND s.mode=o.mode AND s.environment=o.environment WHERE o.id=$1 AND o.lease_token=$2 AND o.lease_until > $3 AND s.config_version=$4 AND s.enabled=true AND s.approved_group_id=o.destination AND s.config_version=o.config_version",
        [job.id, lease, now(), configVersion],
      );
      if (!authorized.rowCount) {
        await finish("suppressed", "line_config_or_lease_changed");
        processed++;
        continue;
      }
      const result = await pushPaymentLine(
        job.destination,
        message,
        job.retry_key,
        env.LINE_CHANNEL_ACCESS_TOKEN!,
        options.fetcher,
      );
      await finish(
        result.kind === "retry" ? "retry" : result.kind,
        result.code,
        result.kind === "retry"
          ? new Date(now().getTime() + retryDelayMs(job.attempts))
          : null,
      );
      processed++;
    } catch {
      await finish(
        "retry",
        "transient_worker_error",
        new Date(now().getTime() + retryDelayMs(job.attempts)),
      );
      processed++;
    }
  }
  return { processed, disabled: false };
}
