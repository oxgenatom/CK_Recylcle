"use client";
import { useEffect, useState } from "react";
import styles from "./FlowAccountSettings.module.css";

type Environment = "sandbox" | "production";
type Connection = {
  source: "database" | "server" | "none";
  allowSubmission: boolean;
  updatedAt: string | null;
};
type Status = {
  companyName: string;
  activeEnvironment: Environment;
  connections: Record<Environment, Connection>;
};
async function api(body?: unknown): Promise<Status> {
  const response = await fetch("/api/settings/flowaccount", {
    method: body ? "PUT" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "ไม่สามารถโหลดการตั้งค่าได้");
  return result;
}
export default function FlowAccountSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [environment, setEnvironment] = useState<Environment>("sandbox");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [allowSubmission, setAllowSubmission] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    api()
      .then((value) => {
        if (!active) return;
        setStatus(value);
        setEnvironment(value.activeEnvironment);
        setAllowSubmission(
          value.connections[value.activeEnvironment].allowSubmission,
        );
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  const connection = status?.connections[environment];
  return (
    <div className={styles.root}>
      <h2>เชื่อมต่อ FlowAccount</h2>
      <p>
        กรอก Client ID และ Client Secret ที่ได้รับจาก FlowAccount
        สำหรับบริษัทของคุณ
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!status && !error && <p role="status">กำลังโหลดการตั้งค่า…</p>}
      {status && (
        <>
          <p>
            <strong>บริษัท: {status.companyName}</strong>
          </p>
          <p>
            ระบบกำลังใช้งาน{" "}
            {status.activeEnvironment === "production"
              ? "Production"
              : "Sandbox"}
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              setBusy(true);
              setError("");
              setMessage("");
              try {
                const value = await api({
                  environment,
                  clientId,
                  clientSecret,
                  allowSubmission,
                });
                setStatus(value);
                setClientId("");
                setClientSecret("");
                setMessage("บันทึกการเชื่อมต่อ FlowAccount แล้ว");
              } catch (e) {
                setError(e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
              } finally {
                setBusy(false);
              }
            }}
          >
            <fieldset disabled={busy}>
              <label>
                สภาพแวดล้อม FlowAccount
                <select
                  value={environment}
                  onChange={(e) => {
                    const value = e.target.value as Environment;
                    setEnvironment(value);
                    setClientId("");
                    setClientSecret("");
                    setMessage("");
                    setError("");
                    setAllowSubmission(
                      status.connections[value].allowSubmission,
                    );
                  }}
                >
                  <option value="sandbox">Sandbox (ทดสอบ)</option>
                  <option value="production">Production (ใช้งานจริง)</option>
                </select>
              </label>
              <p role="status">
                {connection?.source === "database"
                  ? "บันทึกข้อมูล API สำหรับบริษัทนี้แล้ว"
                  : connection?.source === "server"
                    ? "ใช้ข้อมูล API เดิมที่ตั้งไว้บนเซิร์ฟเวอร์"
                    : "ยังไม่ได้ตั้งค่าข้อมูล API"}
              </p>
              {connection?.updatedAt && (
                <p>
                  บันทึกล่าสุด:{" "}
                  {new Date(connection.updatedAt).toLocaleString("th-TH")}
                </p>
              )}
              {environment !== status.activeEnvironment && (
                <p>
                  เมื่อกดบันทึก บริษัทนี้จะเปลี่ยนไปใช้{" "}
                  {environment === "production" ? "Production" : "Sandbox"}
                </p>
              )}
              <label>
                Client ID
                <input
                  name="clientId"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4096}
                  required={connection?.source === "none" || !!clientSecret}
                />
              </label>
              <label>
                Client Secret
                <input
                  name="clientSecret"
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={4096}
                  required={connection?.source === "none" || !!clientId}
                  aria-describedby="flow-secret-help"
                />
              </label>
              <p id="flow-secret-help">
                ค่าลับจะเข้ารหัสก่อนบันทึกและไม่แสดงกลับมา
                เว้นว่างทั้งสองช่องเพื่อใช้ข้อมูลเดิมของสภาพแวดล้อมที่เลือก
                หากต้องการเปลี่ยนข้อมูล ให้กรอก Client ID และ Client Secret
                ใหม่ทั้งสองช่อง
              </p>
              <label className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={allowSubmission}
                  onChange={(e) => setAllowSubmission(e.target.checked)}
                />
                อนุญาตให้บริษัทนี้ส่งเอกสารเข้า FlowAccount ในสภาพแวดล้อมที่เลือก
              </label>
              <p>
                Sandbox และ Production แยกข้อมูลกัน เมื่อเปลี่ยนคีย์ ระบบจะดึงข้อมูลสินค้าและผู้จำหน่ายใหม่
                การเปลี่ยนการเชื่อมต่อจะยกเลิกงานส่งที่ยังรอและให้ตรวจทานเอกสารที่เกี่ยวข้องใหม่
              </p>
              <button type="submit">
                {busy ? "กำลังบันทึก…" : "บันทึกการเชื่อมต่อ FlowAccount"}
              </button>
            </fieldset>
          </form>
          <p>ระบบจัดการ Access Token ให้อัตโนมัติ</p>
          <a
            href="https://developers.flowaccount.com/tutorial/connect/client-credentials-flow/"
            target="_blank"
            rel="noreferrer"
          >
            คู่มือการเชื่อมต่อ FlowAccount
          </a>
        </>
      )}
    </div>
  );
}
