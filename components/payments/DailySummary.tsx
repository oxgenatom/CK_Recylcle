"use client";
import { useEffect, useState } from "react";
import { paymentApi } from "./PaymentApp";
import { bangkokReportClock } from "@/lib/payments/daily-summary";
import styles from "./payments.module.css";
type Preview = {
  date: string;
  digest: string;
  count: number;
  total: string;
  messages: { type: "text"; text: string }[];
  settings: { enabled: boolean; sendTime: string };
  recent: {
    id: string;
    date: string;
    kind: string;
    created_at: string;
    parts: number;
    accepted: number;
    failed: number;
  }[];
};
export default function DailySummary() {
  const [date, setDate] = useState(() => bangkokReportClock(new Date()).date);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [enabled, setEnabled] = useState(false),
    [sendTime, setSendTime] = useState("18:00");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  async function load(selected: string, settings = false) {
    const data = await paymentApi<Preview>(
      "/api/payments/summary?date=" + encodeURIComponent(selected),
    );
    setPreview(data);
    if (settings) {
      setEnabled(data.settings.enabled);
      setSendTime(data.settings.sendTime || "18:00");
    }
  }
  useEffect(() => {
    let active = true;
    setPreview(null);
    setError("");
    paymentApi<Preview>(
      "/api/payments/summary?date=" + encodeURIComponent(date),
    )
      .then((data) => {
        if (active) {
          setPreview(data);
          setEnabled(data.settings.enabled);
          setSendTime(data.settings.sendTime || "18:00");
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [date]);
  async function send() {
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await paymentApi<{ duplicate: boolean }>(
        "/api/payments/summary",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date: preview.date, digest: preview.digest }),
        },
      );
      setNotice(
        result.duplicate
          ? "รายงานชุดนี้อยู่ในประวัติแล้ว ไม่ส่งซ้ำ กรุณาดูสถานะด้านล่าง"
          : "เข้าคิวส่งรายงานแล้ว กดรีเฟรชเพื่อตรวจผลส่ง",
      );
      await load(date);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await paymentApi("/api/payments/summary", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, sendTime }),
      });
      setNotice(
        enabled
          ? `บันทึกแล้ว ส่งรายงานวันละครั้งเวลา ${sendTime} น. ตามเวลาไทย หากเลยเวลาแล้วจะเริ่มวันถัดไป`
          : "ปิดสรุปอัตโนมัติแล้ว ยังใช้ปุ่มส่งรายงานได้",
      );
      await load(date, true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.panel} aria-label="สรุปรายการจ่ายเข้า LINE">
      <h2>สรุปรายการจ่ายประจำวันเข้า LINE</h2>
      <p>
        นับบิลรับสินค้าที่ส่งสำเร็จตามวันที่เอกสาร ไม่รวมบิลยกเลิก/ลบ
        ใช้สถานะยืนยันจ่ายใน CK เท่านั้น ❌ หมายถึงยังไม่ยืนยันจ่ายใน CK
        รายการที่แก้ข้อมูลหลังยืนยันต้องตรวจใหม่
      </p>
      <div className={styles.fields}>
        <label>
          วันที่รายงาน
          <input
            type="date"
            value={date}
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) {
                setDate(e.target.value);
                setNotice("");
              }
            }}
          />
        </label>
        <label>
          เวลาส่งอัตโนมัติ (เวลาไทย)
          <input
            type="time"
            value={sendTime}
            disabled={busy}
            onChange={(e) => setSendTime(e.target.value)}
          />
        </label>
      </div>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        เปิดสรุปอัตโนมัติทุกวัน
      </label>
      <p>
        ส่งสรุปของวันนั้นหนึ่งครั้ง ณ เวลาที่ตั้งไว้
        เปลี่ยนเวลาหลังเวลาส่งจะเริ่มวันถัดไป รายงานยาวจะแบ่งข้อความตามลำดับ
      </p>
      <div className={styles.actions} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit, minmax(min(100%, 220px), 1fr))"}}>
        <button
          type="button"
          disabled={busy || !preview}
          onClick={() => void save()}
        >
          บันทึกเวลาสรุป
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError("");
            void load(date)
              .catch((e) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          รีเฟรชตัวอย่างและสถานะ
        </button>
        <button
          type="button"
          className={styles.primary}
          disabled={busy || !preview}
          onClick={() => void send()}
        >
          ส่งสรุปวันที่เลือกเข้ากลุ่ม LINE
        </button>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className={styles.success} role="status">
          {notice}
        </p>
      )}
      {!preview && !error && <p role="status">กำลังโหลดรายงาน…</p>}
      {preview && (
        <>
          <h3>ตัวอย่างข้อความก่อนส่ง</h3>
          {preview.messages.map((message, i) => (
            <pre
              key={i}
              style={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                fontFamily: "inherit",
              }}
            >
              {message.text}
            </pre>
          ))}
          <h3>ประวัติการส่งสรุปล่าสุด</h3>
          {!preview.recent.length ? (
            <p>ยังไม่มีประวัติการส่งสรุป</p>
          ) : (
            <ul>
              {preview.recent.map((run) => (
                <li key={run.id}>
                  {run.date} ·{" "}
                  {run.kind === "automatic" ? "อัตโนมัติ" : "กดส่ง"} ·{" "}
                  {run.failed
                    ? "มีข้อความส่งไม่สำเร็จ"
                    : run.accepted === run.parts
                      ? "LINE รับข้อความครบแล้ว"
                      : "อยู่ในคิวส่ง"}{" "}
                  ({run.accepted}/{run.parts})
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
