import "server-only";
import { createTransport } from "ck-gmail-smtp";
import { z } from "zod";

export type RecoveryMail = { to: string; url: string; id: string };
export type MailConfig = {
  user: string; password: string; origin: string; secret: string;
  host: string; port: number; encryption: "tls" | "starttls";
  displayName: string; fromEmail: string;
};

export function recoveryBaseConfig(env: Record<string,string|undefined> = process.env) {
  const secret = env.NEXTAUTH_SECRET;
  const url = new URL(env.NEXTAUTH_URL || "http://invalid");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!secret ||
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.hostname === "invalid") {
    throw new Error("password_recovery_not_configured");
  }
  return { origin: url.origin, secret };
}

export function recoveryMailConfig(env: Record<string,string|undefined> = process.env): MailConfig {
  const user = env.CK_RECOVERY_GMAIL_USER?.trim().toLowerCase();
  const password = env.CK_RECOVERY_GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  if (!user || !z.email().safeParse(user).success || !password || !/^[A-Za-z0-9]{16}$/.test(password))
    throw new Error("password_recovery_not_configured");
  return { ...recoveryBaseConfig(env), user, password, host: "smtp.gmail.com", port: 465, encryption: "tls", displayName: "CK Recycle", fromEmail: user };
}

export function gmailTransportOptions(config = recoveryMailConfig()) {
  return {
    host: config.host, port: config.port, secure: config.encryption === "tls", requireTLS: config.encryption === "starttls",
    auth: { user: config.user, pass: config.password },
    tls: { rejectUnauthorized: true, servername: "smtp.gmail.com", minVersion: "TLSv1.2" as const },
    connectionTimeout: 4000, greetingTimeout: 4000, socketTimeout: 8000,
    disableFileAccess: true, disableUrlAccess: true, logger: false as const, debug: false,
  };
}

type RecoverySmtpMessage = {
  from: { name: string; address: string }; to: { address: string }[];
  envelope: { from: string; to: string[] }; subject: string; text: string;
  messageId: string; signal: AbortSignal;
};
export type SmtpFactory = (options: ReturnType<typeof gmailTransportOptions>) => {
  sendMail(message: RecoverySmtpMessage): Promise<{ accepted?: unknown[]; rejected?: unknown[] }>;
  verify?(): Promise<boolean>;
  close(): void;
};

export const defaultSmtpFactory: SmtpFactory = options => createTransport(options);

export async function sendSmtpText(config: MailConfig, to: string, subject: string, text: string, id: string, factory: SmtpFactory = defaultSmtpFactory) {
  // Use structured addresses and an explicit envelope so display-name parsing cannot alter recipients.
  if (!z.email().safeParse(to).success) throw new Error("password_recovery_delivery_failed");
  const transport = factory(gmailTransportOptions(config));
  try {
    const result = await transport.sendMail({
      from: { name: config.displayName, address: config.fromEmail }, to: [{ address: to }],
      envelope: { from: config.fromEmail, to: [to] }, subject, text,
      messageId: "<ck-password-reset-" + id + "@" + config.fromEmail.split("@")[1] + ">",
      signal: AbortSignal.timeout(8000),
    });
    if (result.accepted?.length !== 1 || result.rejected?.length) throw new Error("recipient_not_accepted");
  } catch {
    // No SMTP replies, credentials, addresses or links may escape to application logs.
    throw new Error("password_recovery_delivery_failed");
  } finally {
    transport.close();
  }
}

export async function sendRecoveryMail(mail: RecoveryMail, factory: SmtpFactory = defaultSmtpFactory, supplied?: MailConfig) {
  const config = supplied || await (await import("./system-mail-settings")).loadSystemMailConfig();
  return sendSmtpText(config, mail.to, "ตั้งรหัสผ่านใหม่สำหรับ CK Recycle",
    "มีคำขอตั้งรหัสผ่านใหม่สำหรับบัญชี CK Recycle ของคุณ\n\n" +
    "เปิดลิงก์นี้เพื่อตั้งรหัสผ่านใหม่ (ใช้ได้ครั้งเดียว ภายใน 30 นาที):\n" + mail.url +
    "\n\nหากคุณไม่ได้เป็นผู้ขอ สามารถละเว้นอีเมลนี้ รหัสผ่านเดิมยังใช้งานได้\n" +
    "อย่าส่งต่อลิงก์นี้ให้ผู้อื่น หลังเปลี่ยนรหัสผ่าน คุณต้องเข้าสู่ระบบใหม่ทุกอุปกรณ์", mail.id, factory);
}
