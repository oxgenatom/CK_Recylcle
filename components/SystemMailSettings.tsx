"use client";
import { useEffect,useState } from "react";
import styles from "./SystemMailSettings.module.css";
type Settings={baseUrl:string;host:string;port:465|587;encryption:"tls"|"starttls";user:string;displayName:string;fromEmail:string;version:number;passwordConfigured:boolean;source:string;updatedAt:string|null};
async function api(method="GET",body?:unknown) {
  const response=await fetch("/api/settings/mail",{method,headers:body?{"Content-Type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined,cache:"no-store"});
  const result=await response.json();if(!response.ok)throw Error(result.error||"เปิดการตั้งค่าอีเมลไม่สำเร็จ");return result;
}
export default function SystemMailSettings() {
  const [settings,setSettings]=useState<Settings|null>(null),[password,setPassword]=useState(""),[visible,setVisible]=useState(false),[recipient,setRecipient]=useState("");
  const [busy,setBusy]=useState<"save"|"test"|null>(null),[message,setMessage]=useState(""),[error,setError]=useState("");
  useEffect(()=>{let active=true;api().then(value=>{if(active){setSettings(value);setRecipient(value.user);}}).catch(error=>{if(active)setError(error.message);});return()=>{active=false;};},[]);
  async function submit(action:"save"|"test") {
    if(!settings||busy)return;
    setBusy(action);setError("");setMessage("");
    try {
      const result=await api(action==="save"?"PUT":"POST",{...settings,password,testRecipient:recipient||settings.user});
      if(action==="save"){setSettings(result);setPassword("");setVisible(false);setMessage("บันทึกการตั้งค่าอีเมลแล้ว ระบบกู้รหัสผ่านจะใช้การตั้งค่านี้ทันที");}
      else setMessage(result.message);
    } catch(error){setError(error instanceof Error?error.message:"ทำรายการไม่สำเร็จ");}
    finally{setBusy(null);}
  }
  return <section className={styles.root} aria-labelledby="system-mail-heading">
    <header className={styles.header}><h2 id="system-mail-heading">ตั้งค่าอีเมลระบบ (SMTP)</h2></header>
    <div className={styles.content}>
      <p className={styles.intro}>ใช้ส่งอีเมลกู้รหัสผ่านให้ทุก Tenant เฉพาะผู้ดูแลระบบหลักเท่านั้นที่จัดการได้</p>
      {error&&<p className={styles.error} role="alert">{error}</p>}
      {message&&<p className={styles.success} role="status">{message}</p>}
      {!settings&&!error&&<p role="status">กำลังโหลดการตั้งค่า…</p>}
      {settings&&<form onSubmit={event=>{event.preventDefault();submit("save");}}>
        <fieldset disabled={!!busy}>
          <label>Application Base URL<input value={settings.baseUrl} readOnly aria-describedby="mail-url-help" /></label>
          <p id="mail-url-help" className={styles.help}>ที่อยู่ CK Recycle สำหรับลิงก์กู้รหัสผ่าน ระบบกำหนดให้อัตโนมัติ</p>
          <div className={styles.serverGrid}>
            <label>SMTP Host<input value={settings.host} onChange={event=>setSettings({...settings,host:event.target.value.trim()})} required autoComplete="off" /></label>
            <label>Port<select value={settings.port} onChange={event=>{const port=Number(event.target.value) as 465|587;setSettings({...settings,port,encryption:port===465?"tls":"starttls"});}}><option value={587}>587</option><option value={465}>465</option></select></label>
            <label>Encryption<select value={settings.encryption} onChange={event=>{const encryption=event.target.value as "tls"|"starttls";setSettings({...settings,encryption,port:encryption==="tls"?465:587});}}><option value="starttls">STARTTLS</option><option value="tls">SSL/TLS</option></select></label>
          </div>
          <p className={styles.help}>Gmail ใช้ smtp.gmail.com เลือก STARTTLS / 587 หรือ SSL/TLS / 465</p>
          <div className={styles.pair}>
            <label>Username (อีเมล Gmail)<input type="email" value={settings.user} onChange={event=>{const user=event.target.value;setSettings({...settings,user,fromEmail:settings.fromEmail===settings.user?user:settings.fromEmail});}} autoComplete="off" maxLength={255} required /></label>
            <div><label htmlFor="system-mail-password">Password (App Password)</label><span className={styles.password}><input id="system-mail-password" type={visible?"text":"password"} value={password} onChange={event=>setPassword(event.target.value)} autoComplete="new-password" maxLength={256} placeholder={settings.passwordConfigured?"บันทึกไว้แล้ว — เว้นว่างเพื่อใช้รหัสเดิม":"App Password 16 ตัวอักษร"} /><button type="button" onClick={()=>setVisible(!visible)} aria-label={visible?"ซ่อนรหัสผ่านที่กรอก":"แสดงรหัสผ่านที่กรอก"}>{visible?"ซ่อน":"แสดง"}</button></span></div>
          </div>
          <p className={styles.help}>ใช้ Google App Password แทนรหัสผ่าน Gmail ปกติ รหัสที่บันทึกไว้จะไม่แสดงกลับมา</p>
          <div className={`${styles.pair} ${styles.sender}`}>
            <label>Display Name (From)<input value={settings.displayName} onChange={event=>setSettings({...settings,displayName:event.target.value})} maxLength={100} required /></label>
            <label>System Email (From)<input type="email" value={settings.fromEmail} onChange={event=>setSettings({...settings,fromEmail:event.target.value})} maxLength={255} required /></label>
          </div>
          <p className={styles.help}>อีเมลผู้ส่งต้องตรงกับ Username ของ Gmail</p>
          <label className={styles.recipient}>อีเมลรับทดสอบ<input type="email" value={recipient} onChange={event=>setRecipient(event.target.value)} placeholder={settings.user||"อีเมลที่คุณต้องการรับข้อความทดสอบ"} maxLength={255} /></label>
          <div className={styles.actions}>
            <button className={styles.test} type="button" onClick={()=>submit("test")}>{busy==="test"?"กำลังส่งอีเมลทดสอบ…":"ส่งอีเมลทดสอบ"}</button>
            <button className={styles.save} type="submit">{busy==="save"?"กำลังตรวจและบันทึก…":"บันทึกการตั้งค่า"}</button>
          </div>
        </fieldset>
      </form>}
    </div>
  </section>;
}
