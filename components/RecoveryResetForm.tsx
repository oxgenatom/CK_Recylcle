"use client";
import { useEffect, useRef, useState } from "react";
export default function RecoveryResetForm() {
  const [token, setToken] = useState<string | null>(null), [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false), [done, setDone] = useState(false), [error, setError] = useState("");
  const readLink = useRef(false);
  useEffect(() => {
    const openLink = () => {
      const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
      setToken(value && /^[a-f0-9]{64}$/.test(value) ? value : null);
      setDone(false); setError("");
      // Fragments are never sent to web servers. Remove it from history before rendering the form.
      window.history.replaceState(null, "", "/reset-password");
      setLoaded(true);
    };
    if (!readLink.current) { readLink.current = true; openLink(); }
    // Opening another email link in the same tab may only change the hash, without a remount.
    window.addEventListener("hashchange", openLink);
    return () => window.removeEventListener("hashchange", openLink);
  }, []);
  if (!loaded) return <p role="status">กำลังเปิดลิงก์…</p>;
  if (done) return <><p role="status">ตั้งรหัสผ่านใหม่แล้ว เซสชันเดิมทุกอุปกรณ์ถูกยกเลิก กรุณาเข้าสู่ระบบด้วยรหัสผ่านใหม่</p><a href="/login">เข้าสู่ระบบ</a></>;
  if (!token) return <><p role="alert">ไม่พบลิงก์ตั้งรหัสผ่าน กรุณาเปิดลิงก์จากอีเมลหรือขอลิงก์ใหม่</p><a href="/forgot-password">ขอลิงก์ตั้งรหัสผ่านใหม่</a></>;
  return <>
    <p>ตั้งรหัสผ่านอย่างน้อย 12 ตัวอักษร เมื่อบันทึกแล้วต้องเข้าสู่ระบบใหม่ทุกอุปกรณ์</p>
    <form key={token} onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget, values = new FormData(form);
      const password = String(values.get("password"));
      setError("");
      if (password !== values.get("confirmPassword")) { setError("รหัสผ่านทั้งสองช่องไม่ตรงกัน"); return; }
      if (new TextEncoder().encode(password).length > 256) { setError("รหัสผ่านต้องไม่เกิน 256 ไบต์ กรุณาลดจำนวนตัวอักษร"); return; }
      setBusy(true);
      try {
        const response = await fetch("/api/password-recovery/reset", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        form.reset(); setToken(null); setDone(true);
      } catch (error) { setError(error instanceof Error ? error.message : "ตั้งรหัสผ่านไม่สำเร็จ กรุณาลองใหม่"); }
      finally { setBusy(false); }
    }}>
      <label>รหัสผ่านใหม่<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required /></label>
      <label>ยืนยันรหัสผ่านใหม่<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={256} required /></label>
      <button disabled={busy}>{busy ? "กำลังบันทึก…" : "บันทึกรหัสผ่านใหม่"}</button>
    </form>
    <p role="alert">{error}</p>
    <p><a href="/forgot-password">ขอลิงก์ใหม่</a> · <a href="/login">กลับไปเข้าสู่ระบบ</a></p>
  </>;
}
