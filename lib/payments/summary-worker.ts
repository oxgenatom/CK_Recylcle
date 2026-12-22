import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import "server-only";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { bangkokReportClock } from "./daily-summary";
import { queueDailySummary } from "./summary-service";
import { loadLineEnvironment } from "./line-settings";
import {
  lineReadiness,
  paymentLineScope,
  pushPaymentLine,
  retryDelayMs,
  type LineEnvironment,
} from "./line";

export async function runDailySummaryBatch(
  pool: Pool,
  options: {
    env?: LineEnvironment;
    now?: () => Date;
    fetcher?: typeof fetch;
    limit?: number;
  } = {},
) {
  const source = options.env || process.env;
  const runtime = source.APP_COMPANY_ID ? await loadCompanyFlowScope(source.APP_COMPANY_ID,source,pool) : source;
  if (!runtime.APP_COMPANY_ID || runtime.PAYMENT_LINE_WORKER_ENABLED !== "true")
    return { processed: 0, disabled: true };
  const scope = paymentLineScope(runtime),
    now = options.now || (() => new Date());
  const params = [runtime.APP_COMPANY_ID, scope.mode, scope.environment];
  const config = (
    await pool.query(
      "SELECT enabled,approved_group_id,config_version FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
      params,
    )
  ).rows[0];
  if (!config?.enabled || !config.approved_group_id)
    return { processed: 0, disabled: true };
  const env = await loadLineEnvironment(pool, runtime.APP_COMPANY_ID, runtime);
  if(paymentLineScope(env).environment!==scope.environment)return {processed:0,disabled:false};
  if (lineReadiness(env).missingEnv.length)
    return { processed: 0, disabled: true };
  const clock = bangkokReportClock(now());
  // Setting/changing a time after today's cutoff takes effect tomorrow; no historical replay.
  const schedule = (
    await pool.query(
      "SELECT enabled,send_time,updated_at FROM payment_summary_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
      params,
    )
  ).rows[0];
  if (
    schedule?.enabled &&
    clock.time >= schedule.send_time &&
    new Date(schedule.updated_at) <=
      new Date(`${clock.date}T${schedule.send_time}:00+07:00`)
  ) {
    const c = await pool.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const current = (
        await c.query(
          "SELECT enabled,send_time,updated_at FROM payment_summary_settings WHERE company_id=$1 AND mode=$2 AND environment=$3 FOR SHARE",
          params,
        )
      ).rows[0];
      if (
        current?.enabled &&
        current.send_time === schedule.send_time &&
        new Date(current.updated_at) <=
          new Date(`${clock.date}T${current.send_time}:00+07:00`)
      ) {
        const done = await c.query(
          "SELECT id FROM payment_summary_runs WHERE company_id=$1 AND mode=$2 AND environment=$3 AND report_date=$4 AND kind='automatic'",
          [...params, clock.date],
        );
        if (!done.rowCount)
          await queueDailySummary(
            c,
            runtime.APP_COMPANY_ID,
            env,
            clock.date,
            "automatic",
            "line-worker",
          );
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  await pool.query(
    `UPDATE payment_summary_outbox o SET state='suppressed',last_error_code='line_config_changed',lease_token=NULL,lease_until=NULL
    FROM payment_summary_runs r WHERE o.run_id=r.id AND r.company_id=$1 AND r.mode=$2 AND r.environment=$3
      AND (o.state IN ('queued','retry') OR (o.state='sending' AND o.lease_until<$4))
      AND NOT EXISTS(SELECT 1 FROM payment_line_settings s WHERE s.company_id=r.company_id AND s.mode=r.mode AND s.environment=r.environment AND s.enabled AND s.approved_group_id=r.destination AND s.config_version=r.config_version)`,
    [...params, now()],
  );
  await pool.query(
    `UPDATE payment_summary_outbox o SET state='suppressed',last_error_code='previous_part_failed'
    FROM payment_summary_runs r WHERE o.run_id=r.id AND r.company_id=$1 AND r.mode=$2 AND r.environment=$3 AND o.state IN ('queued','retry')
    AND EXISTS(SELECT 1 FROM payment_summary_outbox p WHERE p.run_id=o.run_id AND p.part<o.part AND p.state IN ('failed','suppressed'))`,
    params,
  );
  let processed = 0;
  for (let i = 0; i < Math.min(options.limit || 10, 50); i++) {
    const lease = randomUUID();
    const job = (
      await pool.query(
        `WITH candidate AS (
      SELECT o.id FROM payment_summary_outbox o JOIN payment_summary_runs r ON r.id=o.run_id
      JOIN payment_line_settings s ON s.company_id=r.company_id AND s.mode=r.mode AND s.environment=r.environment
      WHERE r.company_id=$1 AND r.mode=$2 AND r.environment=$3 AND s.enabled=true AND s.approved_group_id=r.destination AND s.config_version=r.config_version AND s.config_version=$6 AND (r.kind='manual' OR EXISTS(SELECT 1 FROM payment_summary_settings x WHERE x.company_id=r.company_id AND x.mode=r.mode AND x.environment=r.environment AND x.enabled))
      AND ((o.state IN ('queued','retry') AND o.next_attempt_at<=$4) OR (o.state='sending' AND o.lease_until<$4))
      AND NOT EXISTS(SELECT 1 FROM payment_summary_outbox p WHERE p.run_id=o.run_id AND p.part<o.part AND p.state<>'accepted')
      ORDER BY r.created_at,o.part FOR UPDATE OF o SKIP LOCKED LIMIT 1
    ) UPDATE payment_summary_outbox o SET state='sending',lease_token=$5,lease_until=$4::timestamptz+interval '60 seconds',first_attempt_at=COALESCE(first_attempt_at,$4),attempts=attempts+1
      FROM payment_summary_runs r WHERE o.id IN (SELECT id FROM candidate) AND r.id=o.run_id RETURNING o.*,r.destination`,
        [...params, now(), lease, config.config_version],
      )
    ).rows[0];
    if (!job) break;
    const finish = (state: string, code: string, next: Date | null = null) =>
      pool.query(
        "UPDATE payment_summary_outbox SET state=$1,last_error_code=$2,next_attempt_at=COALESCE($3,next_attempt_at),accepted_at=CASE WHEN $1='accepted' THEN $4 ELSE accepted_at END,lease_token=NULL,lease_until=NULL WHERE id=$5 AND lease_token=$6",
        [state, code, next, now(), job.id, lease],
      );
    try {
      if (
        job.attempts > 12 ||
        now().getTime() - new Date(job.first_attempt_at).getTime() >
          23 * 3600000
      ) {
        await finish("failed", "retry_window_or_attempt_limit");
        processed++;
        continue;
      }
      const authorized = await pool.query(
        `SELECT o.id FROM payment_summary_outbox o JOIN payment_summary_runs r ON r.id=o.run_id
        JOIN payment_line_settings s ON s.company_id=r.company_id AND s.mode=r.mode AND s.environment=r.environment
        WHERE o.id=$1 AND o.lease_token=$2 AND o.lease_until>$3 AND s.enabled AND s.approved_group_id=r.destination AND s.config_version=r.config_version AND s.config_version=$4 AND (r.kind='manual' OR EXISTS(SELECT 1 FROM payment_summary_settings x WHERE x.company_id=r.company_id AND x.mode=r.mode AND x.environment=r.environment AND x.enabled))`,
        [job.id, lease, now(), config.config_version],
      );
      if (!authorized.rowCount) {
        await finish("suppressed", "line_config_or_lease_changed");
        processed++;
        continue;
      }
      const result = await pushPaymentLine(
        job.destination,
        job.message,
        job.retry_key,
        env.LINE_CHANNEL_ACCESS_TOKEN!,
        options.fetcher,
      );
      await finish(
        result.kind,
        result.code,
        result.kind === "retry"
          ? new Date(now().getTime() + retryDelayMs(job.attempts))
          : null,
      );
      processed++;
    } catch {
      await finish(
        "retry",
        "transient_summary_error",
        new Date(now().getTime() + retryDelayMs(job.attempts)),
      );
      processed++;
    }
  }
  return { processed, disabled: false };
}
