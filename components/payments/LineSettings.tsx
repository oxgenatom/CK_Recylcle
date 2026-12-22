"use client";
import { useEffect, useState, type FormEvent } from "react";
import { PaymentShell, paymentApi } from "./PaymentApp";
import styles from "./payments.module.css";
import DailySummary from "./DailySummary";
type LineConfiguration = {
  enabled: boolean;
  perPaymentEnabled?: boolean;
  groupId: string | null;
  candidates: { groupId: string; lastEventAt: string }[];
  channelConfigured: boolean;
  webhookConfigured: boolean;
  workerConfigured: boolean;
  webhookUrl: string | null;
  missingEnv: string[];
  stats: { queued: number; failed: number; accepted: number };
  configVersion: number;
  hasAccessToken: boolean;
  hasChannelSecret: boolean;
  encryptionReady: boolean;
  appBaseUrl: string | null;
  settingsError?: string | null;
  credentialSource?: string;
};
export default function LineSettings({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const [data, setData] = useState<LineConfiguration | null>(null),
    [role, setRole] = useState<string>(),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false),
    [groupId, setGroupId] = useState("");
  const [perPaymentEnabled,setPerPaymentEnabled]=useState(true);
  const [accessToken, setAccessToken] = useState(""),
    [channelSecret, setChannelSecret] = useState(""),
    [appBaseUrl, setAppBaseUrl] = useState("");
  async function load() {
    const d = await paymentApi<LineConfiguration>("/api/settings/line");
    setData(d);
    setEnabled(d.enabled);
    setPerPaymentEnabled(d.perPaymentEnabled ?? true);
    setGroupId(d.groupId || "");
    setAppBaseUrl(
      d.appBaseUrl ||
        (window.location.protocol === "https:" ? window.location.origin : ""),
    );
  }
  async function saveCredentials(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await paymentApi("/api/settings/line", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "credentials",
          accessToken,
          channelSecret,
          appBaseUrl: appBaseUrl.trim(),
        }),
      });
      setAccessToken("");
      setChannelSecret("");
      await load();
      setMessage(
        "บันทึกข้อมูลเชื่อมต่อแล้ว ระบบปิดการส่ง LINE ไว้ก่อน กรุณาตรวจ webhook และเลือกกลุ่มอีกครั้งหากเปลี่ยนบอต",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function copyWebhook() {
    if (!data?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(data.webhookUrl);
      setMessage("คัดลอก Webhook URL แล้ว");
    } catch {
      setError("คัดลอกอัตโนมัติไม่ได้ กรุณาเลือกและคัดลอก Webhook URL ที่แสดง");
    }
  }
  useEffect(() => {
    paymentApi<{ role: string }>("/api/me")
      .then((a) => {
        setRole(a.role);
        if (a.role !== "admin")
          throw new Error("เฉพาะแอดมินที่ตั้งค่า LINE ได้");
        return load();
      })
      .catch((e) => setError(e.message));
  }, []);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await paymentApi("/api/settings/line", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, groupId: groupId || null }),
      });
      await load();
      setMessage("บันทึกการตั้งค่าแล้ว");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const ready =
    data?.channelConfigured && data.webhookConfigured && data.workerConfigured;
  const content = (
    <>
      <div className={styles.pageTitle}>
        <div>
          <small>CK Recycle / การเชื่อมต่อ</small>
          {embedded ? <h2>ตั้งค่า LINE กลุ่ม</h2> : <h1>ตั้งค่า LINE กลุ่ม</h1>}
        </div>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {message && (
        <p role="status" className={styles.success}>
          {message}
        </p>
      )}
      {!data ? (
        !error && <p role="status">กำลังโหลดการตั้งค่า…</p>
      ) : (
        <>
          <form
            className={styles.panel}
            onSubmit={saveCredentials}
            autoComplete="off"
          >
            <h2>ข้อมูลเชื่อมต่อ LINE Official Account</h2>
            <p>
              กรอกค่าจาก LINE Developers ที่นี่ ช่อง Token และ Secret
              เป็นช่องรับค่าเท่านั้น ระบบไม่แสดงค่าที่บันทึกกลับมา
              เว้นว่างเพื่อใช้ค่าเดิม
            </p>
            {!data.encryptionReady && (
              <p role="status" className={styles.warning}>
                ต้องตั้งค่าฝั่งเซิร์ฟเวอร์ครั้งแรก: LINE_SETTINGS_ENCRYPTION_KEY
                ก่อนบันทึกข้อมูลเชื่อมต่อ กรุณาให้ผู้ดูแลเซิร์ฟเวอร์ตั้งค่าคีย์
                ไม่ต้องส่ง Token หรือ Secret ในแชต
              </p>
            )}
            {data.settingsError && (
              <p role="alert" className={styles.error}>
                ไม่สามารถอ่านการตั้งค่าที่เข้ารหัสได้
                กรุณาตรวจคีย์ฝั่งเซิร์ฟเวอร์ก่อนบันทึกใหม่
              </p>
            )}
            <div className={styles.fields}>
              <label>
                Channel access token
                <input
                  name="line-access-token"
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    data.hasAccessToken
                      ? "ตั้งค่าแล้ว — เว้นว่างเพื่อใช้ค่าเดิม"
                      : "กรอก Channel access token"
                  }
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  disabled={busy || !data.encryptionReady}
                  spellCheck={false}
                  maxLength={4096}
                />
                <small>
                  {data.hasAccessToken
                    ? "บันทึก Token แล้ว • เว้นว่างเพื่อใช้ค่าเดิม"
                    : "ยังไม่ได้บันทึก Token"}
                </small>
              </label>
              <label>
                Channel secret
                <input
                  name="line-channel-secret"
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    data.hasChannelSecret
                      ? "ตั้งค่าแล้ว — เว้นว่างเพื่อใช้ค่าเดิม"
                      : "กรอก Channel secret"
                  }
                  value={channelSecret}
                  onChange={(e) => setChannelSecret(e.target.value)}
                  disabled={busy || !data.encryptionReady}
                  spellCheck={false}
                  maxLength={256}
                />
                <small>
                  {data.hasChannelSecret
                    ? "บันทึก Secret แล้ว • เว้นว่างเพื่อใช้ค่าเดิม"
                    : "ยังไม่ได้บันทึก Secret"}
                </small>
              </label>
              <label className={styles.full}>
                URL ระบบ (HTTPS)
                <input
                  name="line-app-base-url"
                  type="url"
                  placeholder="https://your-system.example"
                  value={appBaseUrl}
                  onChange={(e) => setAppBaseUrl(e.target.value)}
                  disabled={busy || !data.encryptionReady}
                  pattern="https://.*"
                  maxLength={2048}
                  autoComplete="off"
                />
                <small>
                  URL หลักที่เปิดระบบนี้ได้ ใช้สร้างปุ่มเปิดรายการและ Webhook
                  URL
                </small>
              </label>
            </div>
            <div className={styles.actions}>
              <button
                className={styles.primary}
                disabled={busy || !data.encryptionReady}
              >
                {busy ? "กำลังบันทึก…" : "บันทึกข้อมูลเชื่อมต่อ"}
              </button>
            </div>
          </form>
          <section className={styles.panel}>
            <h2>ความพร้อมของการเชื่อมต่อ</h2>
            <div className={styles.settingsState}>
              <div>
                <small>LINE Official Account</small>
                <b>
                  {data.channelConfigured
                    ? "ตั้งค่าแล้ว"
                    : "ยังไม่มี Token / Secret"}
                </b>
              </div>
              <div>
                <small>Webhook HTTPS</small>
                <b>
                  {data.webhookConfigured
                    ? "พร้อมรับเหตุการณ์"
                    : "ยังตั้งค่าไม่ครบ"}
                </b>
              </div>
              <div>
                <small>ตัวส่งข้อความเบื้องหลัง</small>
                <b>
                  {data.workerConfigured
                    ? "ตั้งค่า worker แล้ว"
                    : "ยังไม่เปิดใช้งาน"}
                </b>
              </div>
              <div>
                <small>คิวแจ้งเตือน</small>
                <b>
                  รอส่ง {data.stats.queued} · ขัดข้อง {data.stats.failed} · LINE
                  รับคำขอ {data.stats.accepted}
                </b>
              </div>
            </div>
            {data.missingEnv.length > 0 && (
              <p className={styles.warning}>
                ผู้ดูแลเซิร์ฟเวอร์ต้องตั้งค่า: {data.missingEnv.join(", ")}{" "}
                โดยกรอกค่าลับในระบบ Environment / Secret ของเซิร์ฟเวอร์
              </p>
            )}
            {data.webhookUrl && (
              <p>
                Webhook URL: <code>{data.webhookUrl}</code>{" "}
                <button type="button" onClick={() => void copyWebhook()}>
                  คัดลอก Webhook URL
                </button>
              </p>
            )}
            <p>
              ตั้งค่า LINE OA และเชิญบอตเข้ากลุ่มก่อน
              กลุ่มที่ระบบรับเหตุการณ์และตรวจสอบแล้วจะแสดงให้เลือกด้านล่าง
            </p>
          </section>
          <form className={styles.panel} onSubmit={save}>
            <h2>กลุ่มสำหรับแจ้งรายการจ่าย</h2>
            <label>
              กลุ่มที่อนุมัติ
              <select
                value={groupId}
                disabled={busy}
                onChange={(e) => setGroupId(e.target.value)}
              >
                <option value="">ยังไม่เลือกกลุ่ม</option>
                {data.candidates.map((candidate) => (
                  <option value={candidate.groupId} key={candidate.groupId}>
                    {candidate.groupId}
                  </option>
                ))}
              </select>
            </label>
            {data.candidates.length === 0 && (
              <p>
                ยังไม่พบกลุ่มจาก webhook
                ขณะนี้ระบบรายการจ่ายยังใช้งานผ่านเว็บได้
              </p>
            )}
            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={enabled}
                disabled={busy || (!ready && !enabled)}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              เปิดส่งข้อความเข้ากลุ่มที่เลือก
            </label>
            <p>
              ปุ่ม “แจ้งโอนแล้ว” ใน LINE
              จะเปิดหน้ารายการและตรวจสิทธิ์แอดมินก่อนให้ยืนยัน
              ไม่สั่งโอนเงินจริง
            </p>
            <div className={styles.actions}>
              <button
                disabled={busy || (enabled && (!ready || !groupId))}
                className={styles.primary}
              >
                {busy ? "กำลังบันทึก…" : "บันทึกการตั้งค่า"}
              </button>
            </div>
          </form>
          <section className={styles.panel}>
            <h2>เรียกดูรายการผ่านบอต</h2>
            <p>ตั้ง Rich menu เป็นข้อความ “รายการโอนเงิน” และ “สรุปรายการวันนี้” หรือพิมพ์คำสั่งในกลุ่มที่อนุมัติ บอตจะแสดงรายการของวันปัจจุบันตามเวลาไทย พร้อมปุ่มคัดลอกบัญชี</p>
            <p>เมนูในแชทส่วนตัวใช้ได้เฉพาะสมาชิกกลุ่มที่อนุมัติ รายการแสดงตามวันที่บิล ส่วนรายการจ่ายอิสระแสดงตามวันที่สร้าง</p>
            <label className={styles.checkbox}><input type="checkbox" checked={perPaymentEnabled} disabled={busy} onChange={e=>setPerPaymentEnabled(e.target.checked)} />แจ้งรอโอนและโอนแล้วอัตโนมัติทีละบิล</label>
            <p>เมื่อปิด ระบบยังสร้างรายการจ่ายและเก็บสรุปรายวันตามการตั้งค่าด้านล่าง ข้อความทีละบิลที่ค้างจะหยุดส่งและไม่ย้อนส่งเมื่อเปิดอีกครั้ง</p>
            <button className={styles.primary} disabled={busy} onClick={async()=>{
              setBusy(true);setError("");
              try{await paymentApi("/api/settings/line",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"notification-mode",perPaymentEnabled})});await load();setMessage("บันทึกรูปแบบการแจ้งเตือนแล้ว");}catch(e){setError((e as Error).message);}finally{setBusy(false);}
            }}>บันทึกรูปแบบการแจ้งเตือน</button>
          </section>
          <DailySummary />
        </>
      )}
    </>
  );
  return embedded ? (
    <div className={`${styles.app} ${styles.embedded}`}>{content}</div>
  ) : (
    <PaymentShell mode="settings" role={role}>
      {content}
    </PaymentShell>
  );
}
