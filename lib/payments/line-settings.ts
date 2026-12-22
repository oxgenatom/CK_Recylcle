import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import { activeMemberships } from "../tenancy-config";
import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { HttpError } from "../http-error";
import type { Actor } from "../model";
import { paymentLineScope, type LineEnvironment } from "./line";

export type LineSettingsQueryable = {
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, any>[]; rowCount?: number | null }>;
};
type CredentialName = "accessToken" | "channelSecret";
export type LineCredentialStatus = {
  encryptionKeyConfigured: boolean;
  storedAccessTokenConfigured: boolean;
  storedChannelSecretConfigured: boolean;
  storedAppBaseUrlConfigured: boolean;
};

function encryptionKey(env: LineEnvironment): Buffer | null {
  const raw = env.LINE_SETTINGS_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw))
    throw new HttpError(
      503,
      "LINE_SETTINGS_ENCRYPTION_KEY ต้องเป็นคีย์ Base64 ขนาด 32 ไบต์",
    );
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32 || key.toString("base64") !== raw)
    throw new HttpError(
      503,
      "LINE_SETTINGS_ENCRYPTION_KEY ต้องเป็นคีย์ Base64 ขนาด 32 ไบต์",
    );
  return key;
}
function aad(company: string, env: LineEnvironment, name: CredentialName) {
  const scope = paymentLineScope(env);
  return Buffer.from(
    JSON.stringify([
      "payment-line-credentials",
      "v1",
      company,
      scope.mode,
      scope.environment,
      name,
    ]),
    "utf8",
  );
}
function encrypt(value: string, key: Buffer, associatedData: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(associatedData);
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    bytes.toString("base64"),
  ].join(".");
}
function decrypt(value: string, key: Buffer, associatedData: Buffer) {
  try {
    const parts = value.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw Error("format");
    const [, ivText, tagText, cipherText] = parts;
    for (const p of [ivText, tagText, cipherText])
      if (
        !p ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(p) ||
        Buffer.from(p, "base64").toString("base64") !== p
      )
        throw Error("encoding");
    const iv = Buffer.from(ivText, "base64"),
      tag = Buffer.from(tagText, "base64"),
      bytes = Buffer.from(cipherText, "base64");
    if (iv.length !== 12 || tag.length !== 16 || !bytes.length)
      throw Error("size");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(associatedData);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(bytes), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new HttpError(
      503,
      "ไม่สามารถอ่านค่าการเชื่อมต่อ LINE ที่เข้ารหัสไว้ได้ กรุณาตรวจคีย์เข้ารหัสฝั่งเซิร์ฟเวอร์",
    );
  }
}
/** Called under the company's row lock when selecting a FlowAccount environment.
 * Reuse only this company's verified LINE connection; keep existing target settings intact.
 * Queued messages, payment data and automatic-summary schedules are never copied.
 */
export async function inheritCompanyLineConfiguration(queryable: LineSettingsQueryable, company: string, target: "sandbox" | "production", env: LineEnvironment = process.env) {
  if(env.CK_MULTI_TENANT_ENABLED!=="true"||env.FLOW_MODE!=="live")return {copied:false};
  const existing=await queryable.query("SELECT 1 FROM payment_line_credentials WHERE company_id=$1 AND mode='live' AND environment=$2",[company,target]);
  if(existing.rowCount)return {copied:false};
  const source=target==="sandbox"?"production":"sandbox";
  const row=(await queryable.query("SELECT access_token_ciphertext,channel_secret_ciphertext,app_base_url FROM payment_line_credentials WHERE company_id=$1 AND mode='live' AND environment=$2",[company,source])).rows[0];
  if(!row?.access_token_ciphertext||!row.channel_secret_ciphertext)return {copied:false};
  const key=encryptionKey(env);
  if(!key)throw new HttpError(503,"ต้องตั้ง LINE_SETTINGS_ENCRYPTION_KEY ให้ตรงกับการเชื่อมต่อ LINE เดิมก่อนเปลี่ยนสภาพแวดล้อม");
  const from={...env,FLOW_MODE:"live",FLOW_ENVIRONMENT:source},to={...env,FLOW_MODE:"live",FLOW_ENVIRONMENT:target};
  const token=encrypt(decrypt(row.access_token_ciphertext,key,aad(company,from,"accessToken")),key,aad(company,to,"accessToken"));
  const secret=encrypt(decrypt(row.channel_secret_ciphertext,key,aad(company,from,"channelSecret")),key,aad(company,to,"channelSecret"));
  await queryable.query("INSERT INTO payment_line_credentials(company_id,mode,environment,access_token_ciphertext,channel_secret_ciphertext,app_base_url,updated_by) SELECT company_id,mode,$2,$3,$4,app_base_url,updated_by FROM payment_line_credentials WHERE company_id=$1 AND mode='live' AND environment=$5 ON CONFLICT DO NOTHING",[company,target,token,secret,source]);
  await queryable.query("INSERT INTO payment_line_groups(company_id,mode,environment,group_id,last_event_at) SELECT company_id,mode,$2,group_id,last_event_at FROM payment_line_groups WHERE company_id=$1 AND mode='live' AND environment=$3 ON CONFLICT DO NOTHING",[company,target,source]);
  await queryable.query("INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id,config_version,configured_by,per_payment_enabled) SELECT company_id,mode,$2,enabled,approved_group_id,config_version,configured_by,per_payment_enabled FROM payment_line_settings WHERE company_id=$1 AND mode='live' AND environment=$3 ON CONFLICT DO NOTHING",[company,target,source]);
  return {copied:true,source};
}
/** Server-only: returned environment contains plaintext secrets. Never return or log this object. */
export async function loadLineEnvironment(
  queryable: LineSettingsQueryable,
  company: string,
  env: LineEnvironment = process.env,
): Promise<LineEnvironment> {
  env=await loadCompanyFlowScope(company,env,queryable);
  if(env.CK_MULTI_TENANT_ENABLED==='true' && company!==(env.CK_LEGACY_COMPANY_ID||process.env.APP_COMPANY_ID)) {
    env={...env,LINE_CHANNEL_ACCESS_TOKEN:undefined,LINE_CHANNEL_SECRET:undefined,CK_LINE_WEBHOOK_COMPANY:company};
  }
  const key = encryptionKey(env);
  const scope = paymentLineScope(env);
  const result = await queryable.query(
    "SELECT access_token_ciphertext,channel_secret_ciphertext,app_base_url FROM payment_line_credentials WHERE company_id=$1 AND mode=$2 AND environment=$3",
    [company, scope.mode, scope.environment],
  );
  const row = result.rows[0];
  if (!row) return { ...env };
  if (!key && (row.access_token_ciphertext || row.channel_secret_ciphertext))
    throw new HttpError(
      503,
      "มีค่า LINE ที่เข้ารหัสไว้ แต่ยังไม่ได้ตั้ง LINE_SETTINGS_ENCRYPTION_KEY ฝั่งเซิร์ฟเวอร์",
    );
  return {
    ...env,
    ...(row.access_token_ciphertext
      ? {
          LINE_CHANNEL_ACCESS_TOKEN: decrypt(
            row.access_token_ciphertext,
            key!,
            aad(company, env, "accessToken"),
          ),
        }
      : {}),
    ...(row.channel_secret_ciphertext
      ? {
          LINE_CHANNEL_SECRET: decrypt(
            row.channel_secret_ciphertext,
            key!,
            aad(company, env, "channelSecret"),
          ),
        }
      : {}),
    ...(row.app_base_url ? { APP_BASE_URL: row.app_base_url } : {}),
  };
}
/** Boolean metadata only; no ciphertext, plaintext, masks, or token fragments. */
export async function getLineCredentialStatus(
  queryable: LineSettingsQueryable,
  company: string,
  env: LineEnvironment = process.env,
): Promise<LineCredentialStatus> {
  env=await loadCompanyFlowScope(company,env,queryable);
  const key = encryptionKey(env);
  const scope = paymentLineScope(env);
  const result = await queryable.query(
    "SELECT access_token_ciphertext IS NOT NULL AS token_configured,channel_secret_ciphertext IS NOT NULL AS secret_configured,app_base_url IS NOT NULL AS origin_configured FROM payment_line_credentials WHERE company_id=$1 AND mode=$2 AND environment=$3",
    [company, scope.mode, scope.environment],
  );
  const row = result.rows[0];
  return {
    encryptionKeyConfigured: Boolean(key),
    storedAccessTokenConfigured: Boolean(row?.token_configured),
    storedChannelSecretConfigured: Boolean(row?.secret_configured),
    storedAppBaseUrlConfigured: Boolean(row?.origin_configured),
  };
}
const credentialText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(
      (s) => !/[\x00-\x20\x7f]/.test(s),
      "Token หรือ Secret ต้องไม่มีช่องว่างหรืออักขระควบคุม",
    )
    .optional();
export const lineCredentialInput = z
  .object({
    accessToken: credentialText(4096),
    channelSecret: credentialText(256),
    appBaseUrl: z.string().trim().max(2048).optional(),
  })
  .strict();
function originOverride(raw: string | undefined) {
  if (raw === undefined) return undefined;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw Error("origin");
    return url.origin;
  } catch {
    throw new HttpError(
      400,
      "URL ระบบต้องเป็น HTTPS origin เช่น https://example.com โดยไม่มี path หรือข้อมูลเข้าสู่ระบบ",
    );
  }
}
/** Reconfiguration only; never sends a LINE message. Blank credentials preserve existing values. */
export async function saveLineCredentials(
  pool: Pick<Pool, "connect">,
  actor: Actor,
  raw: unknown,
  env: LineEnvironment = process.env,
): Promise<{
  saved: true;
  channelChanged: boolean;
  settingsDisabled: boolean;
}> {
  const input = lineCredentialInput.parse(raw),
    key = encryptionKey(env);
  if (!key)
    throw new HttpError(
      503,
      "ต้องตั้ง LINE_SETTINGS_ENCRYPTION_KEY ฝั่งเว็บและ worker ก่อนบันทึก Token หรือ Secret",
    );
  const origin = originOverride(input.appBaseUrl);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // Serializes two first-time saves as well as updates; auth/account operations use this same company row lock.
    const company = await c.query(
      "SELECT id FROM companies WHERE id=$1 FOR UPDATE",
      [actor.company],
    );
    if (!company.rowCount) throw new HttpError(404, "ไม่พบบริษัท");
    const member = await c.query(
      `SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,
      [actor.company, actor.id],
    );
    if (actor.role !== "admin" || member.rows[0]?.role !== "admin")
      throw new HttpError(403, "เฉพาะแอดมินที่ยังมีสิทธิ์เท่านั้น");
    env=await loadCompanyFlowScope(actor.company,env,c);
    const scope=paymentLineScope(env);
    const existing = await c.query(
      "SELECT access_token_ciphertext,channel_secret_ciphertext,app_base_url FROM payment_line_credentials WHERE company_id=$1 AND mode=$2 AND environment=$3 FOR UPDATE",
      [actor.company, scope.mode, scope.environment],
    );
    const previous = existing.rows[0];
    const previousToken = previous?.access_token_ciphertext
      ? decrypt(
          previous.access_token_ciphertext,
          key,
          aad(actor.company, env, "accessToken"),
        )
      : env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || "";
    const previousSecret = previous?.channel_secret_ciphertext
      ? decrypt(
          previous.channel_secret_ciphertext,
          key,
          aad(actor.company, env, "channelSecret"),
        )
      : env.LINE_CHANNEL_SECRET?.trim() || "";
    const channelChanged = Boolean(
      (input.accessToken && input.accessToken !== previousToken) ||
      (input.channelSecret && input.channelSecret !== previousSecret),
    );
    const token = input.accessToken
      ? encrypt(input.accessToken, key, aad(actor.company, env, "accessToken"))
      : previous?.access_token_ciphertext || null;
    const secret = input.channelSecret
      ? encrypt(
          input.channelSecret,
          key,
          aad(actor.company, env, "channelSecret"),
        )
      : previous?.channel_secret_ciphertext || null;
    const base = origin === undefined ? previous?.app_base_url || null : origin;
    await c.query(
      "INSERT INTO payment_line_credentials(company_id,mode,environment,access_token_ciphertext,channel_secret_ciphertext,app_base_url,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(company_id,mode,environment) DO UPDATE SET access_token_ciphertext=EXCLUDED.access_token_ciphertext,channel_secret_ciphertext=EXCLUDED.channel_secret_ciphertext,app_base_url=EXCLUDED.app_base_url,updated_by=EXCLUDED.updated_by,updated_at=now()",
      [
        actor.company,
        scope.mode,
        scope.environment,
        token,
        secret,
        base,
        actor.id,
      ],
    );
    await c.query(
      "INSERT INTO payment_line_settings(company_id,mode,environment,enabled,approved_group_id,config_version,configured_by) VALUES($1,$2,$3,false,NULL,1,$4) ON CONFLICT(company_id,mode,environment) DO UPDATE SET enabled=false,approved_group_id=CASE WHEN $5 THEN NULL ELSE payment_line_settings.approved_group_id END,config_version=payment_line_settings.config_version+1,configured_by=EXCLUDED.configured_by,updated_at=now()",
      [actor.company, scope.mode, scope.environment, actor.id, channelChanged],
    );
    await c.query(
      "UPDATE payment_outbox SET state='suppressed',last_error_code='line_credentials_changed',lease_until=NULL,lease_token=NULL WHERE company_id=$1 AND mode=$2 AND environment=$3 AND state IN ('queued','retry')",
      [actor.company, scope.mode, scope.environment],
    );
    if (channelChanged)
      await c.query(
        "DELETE FROM payment_line_groups WHERE company_id=$1 AND mode=$2 AND environment=$3",
        [actor.company, scope.mode, scope.environment],
      );
    await c.query("COMMIT");
    return { saved: true, channelChanged, settingsDisabled: true };
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
