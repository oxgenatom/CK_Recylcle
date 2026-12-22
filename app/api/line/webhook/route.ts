import { multiTenantEnabled } from "@/lib/tenancy-config";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/http-error";
import { verifyRuntimeTarget } from "@/lib/staging";
import { paymentLineScope, verifyLineSignature } from "@/lib/payments/line";
import { loadLineEnvironment } from "@/lib/payments/line-settings";
import { limitedBody } from "@/lib/limited-body";
import { parseLineCommand } from "@/lib/payments/line-command-message";
import { handleLineCommand, lineCommandEventKey, type CommandEvent } from "@/lib/payments/line-commands";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (
    !process.env.LINE_CHANNEL_SECRET &&
    !process.env.LINE_SETTINGS_ENCRYPTION_KEY
  )
    return Response.json({ error: "LINE is not configured" }, { status: 503 });
  try {
    const raw = Buffer.from(await limitedBody(request, 1024 * 1024)).toString(
      "utf8",
    );
    const company = (multiTenantEnabled()?new URL(request.url).searchParams.get("company"):null)||process.env.APP_COMPANY_ID;
    if (!company) throw new HttpError(503, "LINE is not configured");
    await verifyRuntimeTarget(db());
    if(multiTenantEnabled()) {
      if(company.length>200)throw new HttpError(400,'Invalid company');
      const active=await db().query("SELECT 1 FROM companies c JOIN tenants t ON t.id=c.tenant_id WHERE c.id=$1 AND c.status='active' AND t.status='active'",[company]);
      if(!active.rowCount)throw new HttpError(403,'Inactive company');
    }
    const c = await db().connect();
    let commandEvents: unknown[] = [];
    let effective: Record<string,string|undefined> = {};
    try {
      await c.query("BEGIN");
      // Same lock as credential saves: an old secret cannot repopulate groups after rotation.
      await c.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE", [
        company,
      ]);
      let secret: string | undefined;
      try {
        effective = await loadLineEnvironment(c, company);
        secret = effective.LINE_CHANNEL_SECRET;
      } catch {
        throw new HttpError(503, "LINE configuration unavailable");
      }
      const scope = paymentLineScope(effective);
      if (!secret) throw new HttpError(503, "LINE is not configured");
      if (
        !verifyLineSignature(
          raw,
          request.headers.get("x-line-signature"),
          secret,
        )
      )
        throw new HttpError(401, "Invalid signature");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "Invalid JSON");
      }
      if (!parsed || typeof parsed !== "object")
        throw new HttpError(400, "Invalid webhook");
      const payload = parsed as { events?: unknown[] };
      if (!Array.isArray(payload.events) || payload.events.length > 100)
        throw new HttpError(400, "Invalid webhook events");
      commandEvents = payload.events;
      for (const item of payload.events) {
        const event = item as {
          webhookEventId?: string;
          type?: string;
          source?: { type?: string; groupId?: string };
        } | null;
        if (
          !event ||
          typeof event.webhookEventId !== "string" ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(event.webhookEventId)
        )
          continue;
        const saved = await c.query(
          "INSERT INTO payment_line_webhook_events(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id",
          [lineCommandEventKey(company,event.webhookEventId)],
        );
        if (!saved.rowCount) continue;
        const group =
          event.source?.type === "group" ? event.source.groupId : null;
        if (
          typeof group === "string" &&
          /^C[0-9a-f]{32}$/i.test(group) &&
          event.type !== "leave"
        ) {
          await c.query(
            "INSERT INTO payment_line_groups(company_id,mode,environment,group_id) VALUES($1,$2,$3,$4) ON CONFLICT(company_id,mode,environment,group_id) DO UPDATE SET last_event_at=now()",
            [company, scope.mode, scope.environment, group],
          );
        }
        if (typeof group === "string" && event.type === "leave") {
          await c.query(
            "UPDATE payment_line_settings SET enabled=false,config_version=config_version+1,updated_at=now() WHERE company_id=$1 AND mode=$2 AND environment=$3 AND approved_group_id=$4",
            [company, scope.mode, scope.environment, group],
          );
          await c.query(
            "DELETE FROM payment_line_groups WHERE company_id=$1 AND mode=$2 AND environment=$3 AND group_id=$4",
            [company, scope.mode, scope.environment, group],
          );
        }
      }
      await c.query("COMMIT");
    } catch (error) {
      await c.query("ROLLBACK");
      throw error;
    } finally {
      c.release();
    }
    // Await replies while LINE's single-use reply tokens are fresh. Never substitute a paid push.
    for(let i=0;i<commandEvents.length;i+=5)await Promise.all(commandEvents.slice(i,i+5).map(async rawEvent=>{
      if(!rawEvent||typeof rawEvent!=="object")return;
      const event=rawEvent as CommandEvent;
      if(!event.webhookEventId||!/^[A-Za-z0-9_-]{1,128}$/.test(event.webhookEventId))return;
      const command=parseLineCommand(rawEvent);
      if(command)await handleLineCommand(db(),company,effective,event,command);
    }));
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json(
      { error: "Webhook processing failed" },
      { status: error instanceof HttpError ? error.status : 500 },
    );
  }
}
