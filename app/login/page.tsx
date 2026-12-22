"use client";
import { signIn } from "next-auth/react";
import { useEffect,useState } from "react";
import { safeReturnPath } from "@/lib/safe-return-path";
export default function Login() {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [canSignup,setCanSignup]=useState(false);
  useEffect(()=>{fetch('/api/tenancy?public=1',{cache:'no-store'}).then(r=>r.json()).then(d=>setCanSignup(d.signupEnabled===true)).catch(()=>{});},[]);
  return (
    <main style={{ maxWidth: 420, margin: "60px auto", padding: 24 }}>
      <h1>CK Recycle</h1>
      <h2>เข้าสู่ระบบ</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          const d = new FormData(e.currentTarget);
          try {
            const r = await signIn("password", {
              username: d.get("username"),
              password: d.get("password"),
              redirect: false,
            });
            if (r?.ok) {
              const tenancy=await fetch('/api/tenancy',{cache:'no-store'});
              if(tenancy.ok) {
                const state=await tenancy.json();
                if(!state.selectedCompany) {window.location.href='/companies';return;}
              }
              const response = await fetch('/api/accounts?self=1', { cache: 'no-store' });
              if (!response.ok) throw new Error('Session unavailable');
              const account = await response.json();
              const returnTo = safeReturnPath(new URLSearchParams(window.location.search).get("returnTo"));
              window.location.href = account.self?.must_change ? '/account?returnTo=' + encodeURIComponent(returnTo) : returnTo;
            }
            else
              setError(
                "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง หรือถูกจำกัดการเข้าใช้ชั่วคราว",
              );
          } catch {
            setError("บริการไม่พร้อม");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          ชื่อผู้ใช้
          <input
            name="username"
            autoComplete="username"
            required
            maxLength={40}
          />
        </label>
        <label>
          รหัสผ่าน
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            maxLength={256}
          />
        </label>
        <button disabled={busy}>{busy ? "กำลังตรวจสอบ" : "เข้าสู่ระบบ"}</button>
      </form>
      <p role="alert">{error}</p>
      <p><a href="/forgot-password">ลืมรหัสผ่าน?</a></p>
      {canSignup&&<p><a href="/register">สมัครและสร้าง Tenant ของคุณ</a></p>}
    </main>
  );
}
