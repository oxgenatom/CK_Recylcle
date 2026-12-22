"use client";
import { useState } from "react";
export default function RecoveryRequestForm() {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [error, setError] = useState("");
  return <>
    <form onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      setBusy(true); setMessage(""); setError("");
      try {
        const response = await fetch("/api/password-recovery/request", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier: form.get("identifier") }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        setMessage(result.message);
      } catch (error) { setError(error instanceof Error ? error.message : "ส่งคำขอไม่สำเร็จ กรุณาลองใหม่"); }
      finally { setBusy(false); }
    }}>
      <label>ชื่อผู้ใช้หรืออีเมล
        <input name="identifier" autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={255} required />
      </label>
      <button disabled={busy}>{busy ? "กำลังส่งคำขอ…" : "ส่งลิงก์ตั้งรหัสผ่านใหม่"}</button>
    </form>
    <p role="status" aria-live="polite">{message}</p>
    <p role="alert">{error}</p>
  </>;
}
