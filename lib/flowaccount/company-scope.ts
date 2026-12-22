import "server-only";
import { db } from "../db";
import { HttpError } from "../http-error";
import { multiTenantEnabled } from "../tenancy-config";
import { SANDBOX_BASE, PRODUCTION_BASE } from "./config";
export type FlowEnvironment = Record<string, string | undefined>;
type Queryable = { query(sql: string, values?: unknown[]): Promise<{rows: Record<string, any>[]; rowCount?: number | null}> };
/** Metadata only. Never loads credentials or changes process.env. */
export async function loadCompanyFlowScope(company: string | undefined, env: FlowEnvironment = process.env, pool?: Queryable): Promise<FlowEnvironment> {
  if (!multiTenantEnabled(env) || env.FLOW_MODE !== "live") return env;
  if (!company) throw new HttpError(503, "ต้องระบุบริษัทสำหรับ FlowAccount");
  const result = await (pool || db()).query("SELECT c.flow_environment FROM companies c JOIN tenants t ON t.id=c.tenant_id WHERE c.id=$1 AND c.status='active' AND t.status='active'", [company]);
  if (!result.rowCount) throw new HttpError(403, "บริษัทไม่พร้อมใช้งาน");
  const selected = result.rows[0].flow_environment;
  if (!selected) return env;
  if (selected !== "sandbox" && selected !== "production") throw new HttpError(503, "สภาพแวดล้อม FlowAccount ไม่ถูกต้อง");
  return { ...env, FLOW_ENVIRONMENT: selected, FLOW_BASE_URL: selected === "sandbox" ? SANDBOX_BASE : PRODUCTION_BASE, ...(selected === "sandbox" ? { FLOW_API_APPROVED: "true" } : {}) };
}
