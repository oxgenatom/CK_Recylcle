import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import { activeMemberships } from "../tenancy-config";
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../model";
import { HttpError } from "../http-error";
import { db } from "../db";
import { paymentLineScope, type LineEnvironment } from "./line";
import { buildDailyPaymentSummary, validReportDate } from "./daily-summary";

type Queryable = Pick<PoolClient, "query">;
export async function readDailySummary(
  c: Queryable,
  company: string,
  env: LineEnvironment,
  date: string,
) {
  if (!validReportDate(date)) throw new HttpError(400, "วันที่ไม่ถูกต้อง");
  const scope = paymentLineScope(env);
  const rows = await c.query(
    `SELECT d.body->>'reference' AS reference,COALESCE(p.recipient_name,NULLIF(d.body->'bank'->>'accountName',''),d.body->'supplier'->>'name','') AS recipient_name,
      COALESCE(p.bank_name,d.body->'bank'->>'name','') AS bank_name,COALESCE(p.account_number,d.body->'bank'->>'accountNumber','') AS account_number,d.total::text AS amount,
      COALESCE(p.status='paid',false) AS paid
      FROM receiving_documents d
      LEFT JOIN LATERAL (SELECT p.recipient_name,p.bank_name,p.account_number,p.status FROM payment_requests p
        WHERE p.source_document_id=d.id AND p.company_id=d.company_id AND p.mode=d.mode AND p.environment=$3
          AND p.status IN ('pending','returned','paid') AND p.amount=d.total AND p.source_document_version=d.version
        ORDER BY p.created_at DESC,p.id DESC LIMIT 1) p ON true
      WHERE d.company_id=$1 AND d.mode=$2
        AND COALESCE(d.body->>'catalogEnvironment',CASE WHEN d.mode='mock' THEN 'mock' ELSE 'sandbox' END)=$3
        AND d.body->>'date'=$4 AND d.status='synced' AND COALESCE(d.flow_document_status,'active')='active'
      ORDER BY d.body->>'reference',d.id`,
    [company, scope.mode, scope.environment, date],
  );
  const summary = buildDailyPaymentSummary(
    date,
    rows.rows.map((r) => ({
      reference: r.reference || "—",
      recipientName: r.recipient_name,
      bankName: r.bank_name,
      accountNumber: r.account_number,
      amount: r.amount,
      paid: r.paid,
    })),
  );
  const digest = createHash("sha256")
    .update(JSON.stringify(summary.messages))
    .digest("hex");
  return { ...summary, digest };
}
export async function queueDailySummary(
  c: Queryable,
  company: string,
  env: LineEnvironment,
  date: string,
  kind: "manual" | "automatic",
  requestedBy: string,
  expectedDigest?: string,
) {
  const scope = paymentLineScope(env);
  const cfg = (
    await c.query(
      "SELECT enabled,approved_group_id,config_version FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3 FOR SHARE",
      [company, scope.mode, scope.environment],
    )
  ).rows[0];
  if (!cfg?.enabled || !cfg.approved_group_id)
    throw new HttpError(409, "กรุณาเปิดการแจ้งเตือนและเลือกกลุ่ม LINE ก่อน");
  const report = await readDailySummary(c, company, env, date);
  if (expectedDigest && expectedDigest !== report.digest)
    throw new HttpError(409, "ข้อมูลเปลี่ยนแล้ว กรุณาดูตัวอย่างล่าสุดก่อนส่ง");
  const id = randomUUID();
  const created = await c.query(
    "INSERT INTO payment_summary_runs(id,company_id,mode,environment,report_date,kind,digest,destination,config_version,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id",
    [
      id,
      company,
      scope.mode,
      scope.environment,
      date,
      kind,
      report.digest,
      cfg.approved_group_id,
      cfg.config_version,
      requestedBy,
    ],
  );
  if (!created.rowCount) {
    const previous = await c.query(
      "SELECT id FROM payment_summary_runs WHERE company_id=$1 AND mode=$2 AND environment=$3 AND report_date=$4 AND kind=$5 AND ($5='automatic' OR (digest=$6 AND config_version=$7))",
      [
        company,
        scope.mode,
        scope.environment,
        date,
        kind,
        report.digest,
        cfg.config_version,
      ],
    );
    return {
      id: previous.rows[0]?.id,
      duplicate: true,
      parts: report.messages.length,
    };
  }
  for (const [index, message] of report.messages.entries())
    await c.query(
      "INSERT INTO payment_summary_outbox(id,run_id,part,message,retry_key) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), id, index + 1, JSON.stringify(message), randomUUID()],
    );
  return { id, duplicate: false, parts: report.messages.length };
}
export class DailySummaryService {
  constructor(
    private pool: Pool = db(),
    private env: LineEnvironment = process.env,
  ) {}
  private async transaction<T>(
    actor: Actor,
    fn: (c: PoolClient, env: LineEnvironment) => Promise<T>,
  ) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const member = await c.query(
        `SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,
        [actor.company, actor.id],
      );
      if (actor.role !== "admin" || member.rows[0]?.role !== "admin")
        throw new HttpError(403, "เฉพาะแอดมินที่จัดการสรุป LINE ได้");
      await c.query("SELECT id FROM companies WHERE id=$1 FOR SHARE", [
        actor.company,
      ]);
      const env = await loadCompanyFlowScope(actor.company, this.env, c);
      const result = await fn(c, env);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  preview(actor: Actor, date: string) {
    return this.transaction(actor, async (c, env) => {
      const scope = paymentLineScope(env);
      const settings = (
        await c.query(
          "SELECT enabled,send_time FROM payment_summary_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
          [actor.company, scope.mode, scope.environment],
        )
      ).rows[0];
      const recent = (
        await c.query(
          `SELECT r.id,r.report_date::text AS date,r.kind,r.created_at,
        count(*)::int AS parts,count(*) FILTER(WHERE o.state='accepted')::int AS accepted,
        count(*) FILTER(WHERE o.state IN ('failed','suppressed'))::int AS failed
        FROM payment_summary_runs r JOIN payment_summary_outbox o ON o.run_id=r.id
        WHERE r.company_id=$1 AND r.mode=$2 AND r.environment=$3 GROUP BY r.id ORDER BY r.created_at DESC LIMIT 5`,
          [actor.company, scope.mode, scope.environment],
        )
      ).rows;
      return {
        ...(await readDailySummary(c, actor.company, env, date)),
        settings: {
          enabled: settings?.enabled || false,
          sendTime: settings?.send_time || "",
        },
        recent,
      };
    });
  }
  send(actor: Actor, date: string, digest: string) {
    if (this.env.PAYMENT_LINE_WORKER_ENABLED !== "true")
      throw new HttpError(409, "LINE worker ยังไม่เปิดใช้งาน");
    if (!/^[a-f0-9]{64}$/.test(digest))
      throw new HttpError(400, "กรุณาดูตัวอย่างก่อนส่ง");
    return this.transaction(actor, (c, env) =>
      queueDailySummary(
        c,
        actor.company,
        env,
        date,
        "manual",
        actor.id,
        digest,
      ),
    );
  }
  saveSchedule(actor: Actor, enabled: boolean, sendTime: string) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime))
      throw new HttpError(400, "ระบุเวลาในรูปแบบ HH:mm");
    return this.transaction(actor, async (c, env) => {
      const scope = paymentLineScope(env);
      if (enabled) {
        const cfg = (
          await c.query(
            "SELECT enabled,approved_group_id FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3 FOR SHARE",
            [actor.company, scope.mode, scope.environment],
          )
        ).rows[0];
        if (
          this.env.PAYMENT_LINE_WORKER_ENABLED !== "true" ||
          !cfg?.enabled ||
          !cfg.approved_group_id
        )
          throw new HttpError(409, "กรุณาเปิด LINE worker และเลือกกลุ่มก่อน");
      }
      await c.query(
        "INSERT INTO payment_summary_settings(company_id,mode,environment,enabled,send_time,updated_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(company_id,mode,environment) DO UPDATE SET enabled=EXCLUDED.enabled,send_time=EXCLUDED.send_time,updated_by=EXCLUDED.updated_by,updated_at=now()",
        [
          actor.company,
          scope.mode,
          scope.environment,
          enabled,
          sendTime,
          actor.id,
        ],
      );
      await c.query(
        `UPDATE payment_summary_outbox o SET state='suppressed',last_error_code='summary_schedule_changed'
        FROM payment_summary_runs r WHERE o.run_id=r.id AND r.company_id=$1 AND r.mode=$2 AND r.environment=$3 AND r.kind='automatic' AND o.state IN ('queued','retry')`,
        [actor.company, scope.mode, scope.environment],
      );
      return { enabled, sendTime };
    });
  }
}
