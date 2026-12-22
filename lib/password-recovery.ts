import "server-only";
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { db } from "./db";
import { HttpError } from "./http-error";
import { hashPassword, validPassword, verifyPassword } from "./passwords";
import { multiTenantEnabled } from "./tenancy-config";
import { sendRecoveryMail, type RecoveryMail } from "./password-reset-mail";

export const recoveryMessage = "หากข้อมูลตรงกับบัญชีที่มีอีเมลในระบบ คุณจะได้รับลิงก์ตั้งรหัสผ่านใหม่ กรุณาตรวจกล่องจดหมายและสแปม ลิงก์มีอายุ 30 นาที";
export const recoveryRequestInput = z.object({
  identifier: z.string().trim().toLowerCase().min(3).max(255),
});
export const recoveryResetInput = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().refine(validPassword),
});
const invalidLink = () => new HttpError(400, "ลิงก์ไม่ถูกต้อง หมดอายุ หรือใช้ไปแล้ว กรุณาขอลิงก์ใหม่");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export class PasswordRecoveryService {
  constructor(
    private pool: Pool = db(),
    private deliver: (mail: RecoveryMail) => Promise<void> = sendRecoveryMail,
  ) {}

  private async budget(secret: string, value: string, limit: number) {
    const key = createHmac("sha256", secret).update(value).digest("hex");
    const result = await this.pool.query(
      `INSERT INTO password_reset_limits(key) VALUES($1)
       ON CONFLICT(key) DO UPDATE SET
         attempts=CASE WHEN password_reset_limits.window_start<now()-interval '15 minutes' THEN 1 ELSE password_reset_limits.attempts+1 END,
         window_start=CASE WHEN password_reset_limits.window_start<now()-interval '15 minutes' THEN now() ELSE password_reset_limits.window_start END
       RETURNING attempts`, [key],
    );
    return result.rows[0].attempts <= limit;
  }

  async request(raw: unknown, ip: string, config: { secret: string; origin: string }) {
    const { identifier } = recoveryRequestInput.parse(raw);
    if (!(await this.budget(config.secret, "request-ip:" + ip, 10)))
      throw new HttpError(429, "ขอลิงก์บ่อยเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
    // Identifier throttling is deliberately indistinguishable from a missing account.
    if (!(await this.budget(config.secret, "request-account:" + identifier, 3))) return;
    const scope = multiTenantEnabled() ?
      "EXISTS(SELECT 1 FROM tenant_memberships tm JOIN tenants t ON t.id=tm.tenant_id WHERE tm.identity=a.identity AND tm.status='active' AND t.status='active')" :
      "EXISTS(SELECT 1 FROM memberships m WHERE m.identity=a.identity AND m.company_id=a.company_id AND m.active) AND a.company_id=$2";
    const found = await this.pool.query(
      `SELECT a.identity,a.session_version,p.email FROM password_accounts a
       JOIN profiles p ON p.identity=a.identity
       WHERE (a.username=$1 OR lower(p.email)=$1) AND p.status='active'
         AND p.email IS NOT NULL AND ${scope}`,
      multiTenantEnabled() ? [identifier] : [identifier, process.env.APP_COMPANY_ID],
    );
    const account = found.rows[0];
    if (!account || !z.email().safeParse(account.email).success) return;
    const token = randomBytes(32).toString("hex");
    const tokenHash = digest(token);
    await this.pool.query(
      "INSERT INTO password_reset_tokens(token_hash,identity,email,session_version) VALUES($1,$2,$3,$4)",
      [tokenHash, account.identity, account.email, account.session_version],
    );
    // A later request never revokes an earlier link; unauthenticated callers cannot lock users out.
    try {
      await this.deliver({ to: account.email, url: config.origin + "/reset-password#token=" + token, id: tokenHash });
    } catch {
      // A timeout can still mean the provider accepted the email. Keep this valid, short-lived
      // token so a delayed delivery works; users can request another link within the rate budget.
      console.error("password_recovery_delivery_failed");
    }
  }

  async reset(raw: unknown, ip: string, secret: string) {
    if (!(await this.budget(secret, "reset-ip:" + ip, 20)))
      throw new HttpError(429, "ลองบ่อยเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
    const parsed = recoveryResetInput.safeParse(raw);
    if (!parsed.success) {
      if (raw && typeof raw === "object" && "password" in raw && !validPassword(raw.password))
        throw new HttpError(400, "รหัสผ่านต้องมีอย่างน้อย 12 ตัวอักษร และไม่เกิน 256 ไบต์");
      throw invalidLink();
    }
    const { token, password } = parsed.data;
    const tokenHash = digest(token);
    const hint = await this.pool.query(
      "SELECT identity FROM password_reset_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()", [tokenHash],
    );
    if (!hint.rowCount) throw invalidLink();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // All recovery attempts for an identity serialize on its password row, even with different links.
      const locked = await client.query(
        "SELECT a.*,p.email,p.status FROM password_accounts a JOIN profiles p ON p.identity=a.identity WHERE a.identity=$1 FOR UPDATE OF a,p",
        [hint.rows[0].identity],
      );
      const account = locked.rows[0];
      const valid = await client.query(
        `SELECT 1 FROM password_reset_tokens WHERE token_hash=$1 AND identity=$2
          AND session_version=$3 AND email=$4 AND used_at IS NULL AND expires_at>now()`,
        [tokenHash, account?.identity, account?.session_version, account?.email],
      );
      if (!valid.rowCount || account.status !== "active") throw invalidLink();
      const eligible = multiTenantEnabled()
        ? await client.query(`SELECT 1 FROM tenant_memberships tm JOIN tenants t ON t.id=tm.tenant_id
             WHERE tm.identity=$1 AND tm.status='active' AND t.status='active' LIMIT 1`, [account.identity])
        : await client.query("SELECT 1 FROM memberships WHERE identity=$1 AND company_id=$2 AND active", [account.identity, process.env.APP_COMPANY_ID]);
      if (!eligible.rowCount) throw invalidLink();
      if (await verifyPassword(password, account.password_hash))
        throw new HttpError(400, "กรุณาตั้งรหัสผ่านใหม่ที่ต่างจากรหัสผ่านเดิม");
      const hash = await hashPassword(password);
      await client.query(
        "UPDATE password_accounts SET password_hash=$1,must_change=false,session_version=session_version+1 WHERE identity=$2",
        [hash, account.identity],
      );
      await client.query("UPDATE password_reset_tokens SET used_at=now() WHERE identity=$1 AND used_at IS NULL", [account.identity]);
      await client.query("DELETE FROM login_limits WHERE username=$1", [account.username]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async setEmail(identity: string, raw: unknown, secret: string) {
    if (!(await this.budget(secret, "email-change:" + identity, 10)))
      throw new HttpError(429, "ลองบ่อยเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
    const input = z.object({
      email: z.string().trim().toLowerCase().max(255).pipe(z.email()),
      currentPassword: z.string().max(256),
    }).parse(raw);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const account = (await client.query(
        "SELECT password_hash,must_change FROM password_accounts WHERE identity=$1 FOR UPDATE", [identity],
      )).rows[0];
      if (!account || account.must_change || !(await verifyPassword(input.currentPassword, account.password_hash)))
        throw new HttpError(400, "รหัสผ่านปัจจุบันไม่ถูกต้อง หรือคุณต้องเปลี่ยนรหัสผ่านครั้งแรกก่อน");
      await client.query("UPDATE profiles SET email=$1 WHERE identity=$2", [input.email, identity]);
      await client.query("UPDATE password_reset_tokens SET used_at=now() WHERE identity=$1 AND used_at IS NULL", [identity]);
      await client.query("UPDATE password_accounts SET session_version=session_version+1 WHERE identity=$1", [identity]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505")
        throw new HttpError(400, "ไม่สามารถใช้อีเมลนี้ได้ กรุณาใช้อีเมลอื่น");
      throw error;
    } finally {
      client.release();
    }
  }
}
