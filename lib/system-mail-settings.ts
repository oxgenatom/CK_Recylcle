import "server-only";
import { createCipheriv,createDecipheriv,randomBytes,randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { db } from "./db";
import { HttpError } from "./http-error";
import { defaultSmtpFactory,gmailTransportOptions,recoveryBaseConfig,recoveryMailConfig,sendSmtpText,type MailConfig,type SmtpFactory } from "./password-reset-mail";
type Env=Record<string,string|undefined>;
type Row={host:string;port:number;encryption:"tls"|"starttls";username:string;display_name:string;from_email:string;password_ciphertext:string;version:number;updated_at:Date|string};
export function canManageSystemMail(identity:string,env:Env=process.env) {
  return (env.CK_SYSTEM_MAIL_ADMIN_IDS||"").split(",").map(value=>value.trim()).filter(Boolean).includes(identity);
}
function requireManager(identity:string,env:Env) {
  if(!canManageSystemMail(identity,env))throw new HttpError(403,"เฉพาะผู้ดูแลระบบหลัก");
}
function encryptionKey(env:Env) {
  const value=env.CK_INTEGRATION_ENCRYPTION_KEY||"";
  if(!/^[A-Za-z0-9+/]{43}=$/.test(value)||Buffer.from(value,"base64").length!==32||Buffer.from(value,"base64").toString("base64")!==value)
    throw new HttpError(503,"ระบบยังไม่พร้อมบันทึกการตั้งค่าอีเมล");
  return Buffer.from(value,"base64");
}
function encrypt(password:string,user:string,env:Env) {
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",encryptionKey(env),iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["ck-system-mail","v1","smtp.gmail.com",user])));
  const data=Buffer.concat([cipher.update(password,"utf8"),cipher.final()]);
  return ["v1",iv.toString("base64"),cipher.getAuthTag().toString("base64"),data.toString("base64")].join(".");
}
function decrypt(row:Row,env:Env) {
  try {
    const [version,iv,tag,data,...rest]=row.password_ciphertext.split(".");
    if(version!=="v1"||rest.length||!iv||!tag||!data)throw Error("format");
    const decipher=createDecipheriv("aes-256-gcm",encryptionKey(env),Buffer.from(iv,"base64"));
    decipher.setAAD(Buffer.from(JSON.stringify(["ck-system-mail","v1",row.host,row.username])));
    decipher.setAuthTag(Buffer.from(tag,"base64"));
    const password=Buffer.concat([decipher.update(Buffer.from(data,"base64")),decipher.final()]).toString("utf8");
    if(!/^[A-Za-z0-9]{16}$/.test(password))throw Error("password");
    return password;
  } catch {throw new HttpError(503,"อ่านการตั้งค่าอีเมลไม่สำเร็จ กรุณาติดต่อผู้ดูแลระบบหลัก");}
}
const input=z.object({
  baseUrl:z.string().max(2048),host:z.literal("smtp.gmail.com"),port:z.union([z.literal(465),z.literal(587)]),encryption:z.enum(["tls","starttls"]),
  user:z.string().trim().toLowerCase().max(255).pipe(z.email()),
  displayName:z.string().trim().min(1).max(100).refine(value=>!/[\r\n]/.test(value)),
  fromEmail:z.string().trim().toLowerCase().max(255).pipe(z.email()),
  password:z.string().max(256).default(""),version:z.number().int().min(0),
});
function configFor(row:Row,password:string,env:Env):MailConfig {
  if(row.host!=="smtp.gmail.com"||row.from_email!==row.username||!((row.port===465&&row.encryption==="tls")||(row.port===587&&row.encryption==="starttls")))
    throw new HttpError(503,"การตั้งค่าอีเมลไม่ถูกต้อง");
  return {...recoveryBaseConfig(env),user:row.username,password,host:row.host,port:row.port,encryption:row.encryption,displayName:row.display_name,fromEmail:row.from_email};
}
export async function loadSystemMailConfig(pool:Pick<Pool,"query">=db(),env:Env=process.env):Promise<MailConfig> {
  const row=(await pool.query("SELECT * FROM system_mail_settings WHERE id=true")).rows[0] as Row|undefined;
  return row?configFor(row,decrypt(row,env),env):recoveryMailConfig(env);
}
export async function systemMailStatus(identity:string,pool:Pick<Pool,"query">=db(),env:Env=process.env) {
  requireManager(identity,env);
  const row=(await pool.query("SELECT host,port,encryption,username,display_name,from_email,version,updated_at FROM system_mail_settings WHERE id=true")).rows[0] as Row|undefined;
  const defaults={baseUrl:recoveryBaseConfig(env).origin,host:"smtp.gmail.com",port:587,encryption:"starttls",user:"",displayName:"CK Recycle",fromEmail:"",version:0,passwordConfigured:false,updatedAt:null as string|Date|null,source:"none"};
  if(row)return {...defaults,host:row.host,port:row.port,encryption:row.encryption,user:row.username,displayName:row.display_name,fromEmail:row.from_email,version:row.version,passwordConfigured:true,updatedAt:row.updated_at,source:"database"};
  try {const legacy=recoveryMailConfig(env);return {...defaults,port:legacy.port,encryption:legacy.encryption,user:legacy.user,fromEmail:legacy.fromEmail,passwordConfigured:true,source:"server"};} catch {return defaults;}
}
async function draft(identity:string,raw:unknown,pool:Pool,env:Env) {
  requireManager(identity,env);
  const value=input.parse(raw),base=recoveryBaseConfig(env);
  if(value.baseUrl!==base.origin)throw new HttpError(400,"URL ต้องตรงกับที่อยู่ CK Recycle ที่ระบบกำหนด");
  if(!((value.port===465&&value.encryption==="tls")||(value.port===587&&value.encryption==="starttls")))throw new HttpError(400,"เลือก SSL/TLS กับพอร์ต 465 หรือ STARTTLS กับพอร์ต 587");
  if(value.fromEmail!==value.user)throw new HttpError(400,"อีเมลผู้ส่งต้องตรงกับ Username ของ Gmail");
  const row=(await pool.query("SELECT * FROM system_mail_settings WHERE id=true")).rows[0] as Row|undefined;
  if(value.version!==(row?.version||0))throw new HttpError(409,"การตั้งค่าเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่");
  let password=value.password.replace(/\s/g,"");
  if(!password) {
    if(row&&row.username===value.user&&row.host===value.host)password=decrypt(row,env);
    else if(!row) {try {const legacy=recoveryMailConfig(env);if(legacy.user===value.user)password=legacy.password;}catch{}}
  }
  if(!/^[A-Za-z0-9]{16}$/.test(password))throw new HttpError(400,"กรุณากรอก Google App Password 16 ตัวอักษร สำหรับ Gmail นี้");
  return {value,config:{...base,user:value.user,password,host:value.host,port:value.port,encryption:value.encryption,displayName:value.displayName,fromEmail:value.fromEmail} as MailConfig};
}
async function verify(config:MailConfig,factory:SmtpFactory) {
  const transport=factory(gmailTransportOptions(config));
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    if(!transport.verify)throw Error("verify_missing");
    const result=await Promise.race([transport.verify(),new Promise((_,reject)=>{timer=setTimeout(()=>{transport.close();reject(Error("timeout"));},8000);})]);
    if(result!==true)throw Error("verification_failed");
  } catch {throw new HttpError(400,"เชื่อมต่อ Gmail ไม่สำเร็จ กรุณาตรวจ Username และ App Password");}
  finally {if(timer)clearTimeout(timer);transport.close();}
}
export async function saveSystemMail(identity:string,raw:unknown,pool:Pool=db(),env:Env=process.env,factory:SmtpFactory=defaultSmtpFactory) {
  const {value,config}=await draft(identity,raw,pool,env);
  // Encrypt before connecting; a missing server key must never trigger a credential transmission.
  const ciphertext=encrypt(config.password,config.user,env);
  await verify(config,factory);
  const client=await pool.connect();
  try {
    await client.query("BEGIN");await client.query("SELECT pg_advisory_xact_lock(724020)");
    const row=(await client.query("SELECT version FROM system_mail_settings WHERE id=true FOR UPDATE")).rows[0];
    if(value.version!==(row?.version||0))throw new HttpError(409,"การตั้งค่าเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่");
    await client.query(`INSERT INTO system_mail_settings(id,host,port,encryption,username,display_name,from_email,password_ciphertext,updated_by)
      VALUES(true,$1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET host=$1,port=$2,encryption=$3,username=$4,display_name=$5,from_email=$6,password_ciphertext=$7,updated_by=$8,updated_at=now(),version=system_mail_settings.version+1`,
      [config.host,config.port,config.encryption,config.user,config.displayName,config.fromEmail,ciphertext,identity]);
    await client.query("INSERT INTO system_mail_audit(actor,action,detail) VALUES($1,'saved',$2)",[identity,JSON.stringify({host:config.host,port:config.port,encryption:config.encryption})]);
    await client.query("COMMIT");
  } catch(error) {await client.query("ROLLBACK");throw error;} finally {client.release();}
  return systemMailStatus(identity,pool,env);
}
export async function testSystemMail(identity:string,raw:unknown,pool:Pool=db(),env:Env=process.env,factory:SmtpFactory=defaultSmtpFactory) {
  requireManager(identity,env);
  const budget=await pool.query(`INSERT INTO system_mail_test_limits(identity) VALUES($1) ON CONFLICT(identity) DO UPDATE SET
    attempts=CASE WHEN system_mail_test_limits.window_start<now()-interval '15 minutes' THEN 1 ELSE system_mail_test_limits.attempts+1 END,
    window_start=CASE WHEN system_mail_test_limits.window_start<now()-interval '15 minutes' THEN now() ELSE system_mail_test_limits.window_start END RETURNING attempts`,[identity]);
  if(budget.rows[0].attempts>3)throw new HttpError(429,"ส่งอีเมลทดสอบบ่อยเกินไป กรุณารอ 15 นาที");
  const {config}=await draft(identity,raw,pool,env);
  const recipient=z.email().parse((raw as Record<string,unknown>).testRecipient);
  try {
    await sendSmtpText(config,recipient,"ทดสอบอีเมลระบบ CK Recycle","อีเมลนี้ใช้ยืนยันการตั้งค่า SMTP ของ CK Recycle ไม่มีรหัสผ่านหรือลิงก์กู้บัญชี\nหากได้รับอีเมลนี้ แสดงว่าระบบส่งอีเมลถึงที่อยู่นี้ได้",randomUUID(),factory);
  } catch {
    await pool.query("INSERT INTO system_mail_audit(actor,action) VALUES($1,'test_failed')",[identity]);
    throw new HttpError(400,"ส่งอีเมลทดสอบไม่สำเร็จ กรุณาตรวจการตั้งค่า Gmail");
  }
  await pool.query("INSERT INTO system_mail_audit(actor,action) VALUES($1,'test_accepted')",[identity]);
  return {message:"ส่งอีเมลทดสอบแล้ว กรุณาตรวจกล่องจดหมายและสแปม"};
}
