import { loadCompanyFlowScope } from "@/lib/flowaccount/company-scope";
import { activeMemberships } from "@/lib/tenancy-config";
import { actor, HttpError } from "@/lib/auth";
import { db } from "@/lib/db";
import { lineReadiness, paymentLineScope } from "@/lib/payments/line";
import {
  getLineCredentialStatus,
  loadLineEnvironment,
  saveLineCredentials,
} from "@/lib/payments/line-settings";
import { paymentJson, paymentError } from "@/lib/payments/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
async function handle(request: Request) {
  try {
    const a = await actor();
    if (a.role !== "admin") throw new HttpError(403, "เฉพาะแอดมิน");
    const scope = paymentLineScope(await loadCompanyFlowScope(a.company));
    if (request.method === "PUT") {
      const value = await paymentJson(request);
      if (value?.action === "credentials") {
        const { action: _action, ...fields } = value;
        return Response.json(await saveLineCredentials(db(), a, fields), {
          headers,
        });
      }
      if(value?.action === "notification-mode") {
        if(typeof value.perPaymentEnabled!=="boolean")throw new HttpError(400,"ข้อมูลตั้งค่าไม่ถูกต้อง");
        const c=await db().connect();
        try{
          await c.query("BEGIN");
          await c.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE",[a.company]);
          const member=await c.query(`SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,[a.company,a.id]);
          if(member.rows[0]?.role!=="admin")throw new HttpError(403,"สิทธิ์แอดมินถูกยกเลิก");
          const updated=await c.query("UPDATE payment_line_settings SET per_payment_enabled=$4,configured_by=$5,updated_at=now() WHERE company_id=$1 AND mode=$2 AND environment=$3 RETURNING company_id",[a.company,scope.mode,scope.environment,value.perPaymentEnabled,a.id]);
          if(!updated.rowCount)throw new HttpError(409,"กรุณาตั้งค่ากลุ่ม LINE ก่อน");
          if(!value.perPaymentEnabled)await c.query("UPDATE payment_outbox SET state='disabled',last_error_code='per_payment_notifications_disabled',lease_token=NULL,lease_until=NULL WHERE company_id=$1 AND mode=$2 AND environment=$3 AND state IN ('queued','processing','sending','retry')",[a.company,scope.mode,scope.environment]);
          await c.query("COMMIT");
        }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
        return Response.json({saved:true,perPaymentEnabled:value.perPaymentEnabled},{headers});
      }
      if (
        !value ||
        typeof value.enabled !== "boolean" ||
        !(
          value.groupId === null ||
          (typeof value.groupId === "string" &&
            /^C[0-9a-f]{32}$/i.test(value.groupId))
        )
      )
        throw new HttpError(400, "ข้อมูลตั้งค่าไม่ถูกต้อง");
      const c = await db().connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE", [
          a.company,
        ]);
        const active = await c.query(
          `SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,
          [a.company, a.id],
        );
        if (active.rows[0]?.role !== "admin")
          throw new HttpError(403, "สิทธิ์แอดมินถูกยกเลิก");
        const ready = lineReadiness(await loadLineEnvironment(c, a.company));
        if (value.enabled && (ready.missingEnv.length || !value.groupId))
          throw new HttpError(
            400,
            "กรุณาตั้งค่า LINE และกลุ่มให้ครบก่อนเปิดใช้งาน",
          );
        if (value.groupId) {
          const group = await c.query(
            "SELECT group_id FROM payment_line_groups WHERE company_id=$1 AND mode=$2 AND environment=$3 AND group_id=$4 FOR SHARE",
            [a.company, scope.mode, scope.environment, value.groupId],
          );
          if (!group.rowCount)
            throw new HttpError(
              400,
              "เลือกกลุ่มที่ได้รับจาก webhook ที่ตรวจสอบแล้วเท่านั้น",
            );
        }
        await c.query(
          "INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id,configured_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(company_id,mode,environment) DO UPDATE SET enabled=EXCLUDED.enabled,approved_group_id=EXCLUDED.approved_group_id,configured_by=EXCLUDED.configured_by,config_version=payment_line_settings.config_version+1,updated_at=now()",
          [
            a.company,
            scope.mode,
            scope.environment,
            value.enabled,
            value.groupId,
            a.id,
          ],
        );
        await c.query(
          "UPDATE payment_outbox SET state='suppressed',last_error_code='line_config_changed' WHERE company_id=$1 AND mode=$2 AND environment=$3 AND state IN ('queued','retry')",
          [a.company, scope.mode, scope.environment],
        );
        await c.query("COMMIT");
      } catch (error) {
        await c.query("ROLLBACK");
        throw error;
      } finally {
        c.release();
      }
    }
    const credentialStatus = await getLineCredentialStatus(db(), a.company);
    let effective: Record<string, string | undefined>;
    let settingsError: string | null = null;
    try {
      effective = await loadLineEnvironment(db(), a.company);
    } catch {
      effective = {
        ...process.env,
        LINE_CHANNEL_ACCESS_TOKEN: undefined,
        LINE_CHANNEL_SECRET: undefined,
      };
      settingsError =
        "ไม่สามารถอ่านค่าที่เข้ารหัสได้ ให้ผู้ดูแลตรวจสอบกุญแจเข้ารหัสบนเว็บและ Worker";
    }
    const ready = lineReadiness(effective);
    const [settings, groups, stats] = await Promise.all([
      db().query(
        "SELECT enabled,approved_group_id,config_version,per_payment_enabled FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
        [a.company, scope.mode, scope.environment],
      ),
      db().query(
        "SELECT group_id,last_event_at FROM payment_line_groups WHERE company_id=$1 AND mode=$2 AND environment=$3 ORDER BY last_event_at DESC",
        [a.company, scope.mode, scope.environment],
      ),
      db().query(
        "SELECT state,count(*)::int AS count FROM payment_outbox WHERE company_id=$1 AND mode=$2 AND environment=$3 GROUP BY state",
        [a.company, scope.mode, scope.environment],
      ),
    ]);
    const counts: Record<string, number> = {};
    stats.rows.forEach((r) => {
      counts[r.state] = r.count;
    });
    const { origin, ...readiness } = ready;
    return Response.json(
      {
        enabled: settings.rows[0]?.enabled || false,
        perPaymentEnabled: settings.rows[0]?.per_payment_enabled ?? true,
        groupId: settings.rows[0]?.approved_group_id || null,
        configVersion: settings.rows[0]?.config_version || 0,
        candidates: groups.rows.map((r) => ({
          groupId: r.group_id,
          lastEventAt: new Date(r.last_event_at).toISOString(),
        })),
        ...readiness,
        hasAccessToken:
          credentialStatus.storedAccessTokenConfigured ||
          Boolean(process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim()),
        hasChannelSecret:
          credentialStatus.storedChannelSecretConfigured ||
          Boolean(process.env.LINE_CHANNEL_SECRET?.trim()),
        encryptionReady: credentialStatus.encryptionKeyConfigured,
        appBaseUrl: origin || "",
        settingsError,
        stats: {
          queued:
            (counts.queued || 0) + (counts.retry || 0) + (counts.sending || 0),
          failed: counts.failed || 0,
          accepted: counts.accepted || 0,
        },
      },
      { headers },
    );
  } catch (error) {
    return paymentError(error);
  }
}
export const GET = handle;
export const PUT = handle;
