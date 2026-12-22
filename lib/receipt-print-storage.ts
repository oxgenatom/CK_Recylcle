import "server-only";
import { activeMemberships } from "./tenancy-config";
import { loadCompanyFlowScope } from "./flowaccount/company-scope";
import { db } from "./db";
import { mode } from "./flowaccount/client";
import { HttpError } from "./http-error";
import type { Actor } from "./model";
import {
  defaultReceiptPrintSettings,
  receiptPrintSettingsSchema,
  type ReceiptPrintConfiguration,
} from "./receipt-print-settings";

export async function receiptPrintScope(company: string) {
  const currentMode = mode();
  const env = await loadCompanyFlowScope(company);
  return [currentMode, currentMode === "mock" ? "mock" : env.FLOW_ENVIRONMENT || "sandbox"];
}

export async function getReceiptPrintSettings(
  a: Actor,
): Promise<ReceiptPrintConfiguration> {
  const [currentMode, environment] = await receiptPrintScope(a.company);
  const result = await db().query(
    "SELECT settings,version FROM receipt_print_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",
    [a.company, currentMode, environment],
  );
  const company = result.rows[0] ? null : (await db().query("SELECT name FROM companies WHERE id=$1", [a.company])).rows[0];
  return result.rows[0]
    ? {
        settings: receiptPrintSettingsSchema.parse(result.rows[0].settings),
        version: result.rows[0].version,
      }
    : { settings: { ...defaultReceiptPrintSettings, companyName: company?.name || defaultReceiptPrintSettings.companyName }, version: 0 };
}

export async function saveReceiptPrintSettings(
  a: Actor,
  raw: unknown,
  version: number,
): Promise<ReceiptPrintConfiguration> {
  if (a.role !== "admin")
    throw new HttpError(403, "เฉพาะแอดมินที่แก้ไขรูปแบบบิลได้");
  const settings = receiptPrintSettingsSchema.parse(raw);
  const [currentMode, environment] = await receiptPrintScope(a.company);
  const c = await db().connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE", [
      a.company,
    ]);
    const member = await c.query(
      `SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,
      [a.company, a.id],
    );
    if (member.rows[0]?.role !== "admin")
      throw new HttpError(403, "สิทธิ์แอดมินถูกยกเลิก");
    const previous = await c.query(
      "SELECT version FROM receipt_print_settings WHERE company_id=$1 AND mode=$2 AND environment=$3 FOR UPDATE",
      [a.company, currentMode, environment],
    );
    if ((previous.rows[0]?.version ?? 0) !== version)
      throw new HttpError(
        409,
        "มีผู้แก้ไขการตั้งค่าแล้ว กรุณาโหลดค่าล่าสุดก่อนบันทึกอีกครั้ง",
      );
    const saved = await c.query(
      `INSERT INTO receipt_print_settings(company_id,mode,environment,settings,updated_by)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT(company_id,mode,environment)
       DO UPDATE SET settings=EXCLUDED.settings,updated_by=EXCLUDED.updated_by,updated_at=now(),version=receipt_print_settings.version+1
       RETURNING version`,
      [a.company, currentMode, environment, JSON.stringify(settings), a.id],
    );
    await c.query("COMMIT");
    return { settings, version: saved.rows[0].version };
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}
