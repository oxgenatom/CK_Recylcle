"use client";
import { useState, useEffect } from "react";
import { signOut } from "next-auth/react";
import BankSettings from "@/components/BankSettings";
import { safeReturnPath } from "@/lib/safe-return-path";
import LineSettings from "@/components/payments/LineSettings";
import FlowAccountSettings from "@/components/FlowAccountSettings";
import SystemMailSettings from "@/components/SystemMailSettings";
import styles from "./account.module.css";
type User = {
  identity: string;
  username: string;
  display_name: string;
  role: string;
  active: boolean;
  must_change: boolean;
  can_review: boolean;
  can_approve: boolean;
  email?: string | null;
};
async function call(body?: unknown, self = false) {
  const r = await fetch("/api/accounts" + (self ? "?self=1" : ""), {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const d = await r.json();
  if (!r.ok) throw Error(d.error);
  return d;
}
export default function Account() {
  const [tab, setTab] = useState<
    "account" | "banks" | "employees" | "line" | "flowaccount" | "mail"
  >("account");
  const [me, setMe] = useState<{ self: User; role: string; mailAdmin?:boolean } | null>(null),
    [users, setUsers] = useState<User[]>([]),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(false);
  async function refresh() {
    const m = await call(undefined, true);
    const capability=await fetch('/api/settings/mail?capability=1',{cache:'no-store'}).then(response=>response.ok?response.json():{canManage:false}).catch(()=>({canManage:false}));
    setMe({...m,mailAdmin:capability.canManage===true});
    if (m.role === "admin" && !m.self?.must_change) setUsers(await call());
  }
  useEffect(() => {
    refresh().catch((e) => setMsg(e.message));
  }, []);
  async function run(b: unknown) {
    setBusy(true);
    setMsg("");
    try {
      const r = await call(b);
      if (r.relogin) {
        const returnTo = safeReturnPath(
          new URLSearchParams(window.location.search).get("returnTo"),
        );
        await signOut({
          callbackUrl: "/login?returnTo=" + encodeURIComponent(returnTo),
        });
        return;
      }
      await refresh();
      setMsg("บันทึกแล้ว");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className={styles.root}>
      <h1>บัญชีผู้ใช้ CK Recycle</h1>
      <p role="status">{msg}</p>
      {me?.self && (
        <>
          <p>
            {me.self.display_name} ({me.self.username})
          </p>
          {me.self.must_change && <p>ต้องเปลี่ยนรหัสผ่านก่อนเริ่มใช้งาน</p>}
          <nav
            className={styles.tabs}
            role="tablist"
            aria-label="ตั้งค่าบัญชีและระบบ"
          >
            <button
              id="account-tab"
              type="button"
              role="tab"
              aria-controls="account-panel"
              aria-selected={tab === "account"}
              onClick={() => setTab("account")}
            >
              บัญชีและรหัสผ่าน
            </button>
            {!me.self.must_change && ["admin", "editor"].includes(me.role) && (
              <button
                id="banks-tab"
                type="button"
                role="tab"
                aria-controls="banks-panel"
                aria-selected={tab === "banks"}
                onClick={() => setTab("banks")}
              >
                ธนาคารผู้จำหน่าย
              </button>
            )}
            {!me.self.must_change && me.role === "admin" && (
              <>
                <button
                  id="employees-tab"
                  type="button"
                  role="tab"
                  aria-controls="employees-panel"
                  aria-selected={tab === "employees"}
                  onClick={() => setTab("employees")}
                >
                  พนักงาน
                </button>
                <button
                  id="line-tab"
                  type="button"
                  role="tab"
                  aria-controls="line-panel"
                  aria-selected={tab === "line"}
                  onClick={() => setTab("line")}
                >
                  ตั้งค่า LINE
                </button>
                <button
                  id="flowaccount-tab"
                  type="button"
                  role="tab"
                  aria-controls="flowaccount-panel"
                  aria-selected={tab === "flowaccount"}
                  onClick={() => setTab("flowaccount")}
                >
                  ตั้งค่า FlowAccount
                </button>
              </>
            )}
            {!me.self.must_change&&me.mailAdmin&&<button id="mail-tab" type="button" role="tab" aria-controls="mail-panel" aria-selected={tab==="mail"} onClick={()=>setTab("mail")}>ตั้งค่าอีเมลระบบ</button>}
          </nav>
          {!me.self.must_change && <p><a className="settings-button" href="/settings/receipts">ตั้งค่าบิล / ออกแบบหัว–ท้ายบิล</a></p>}
          {!me.self.must_change&&me.mailAdmin&&tab==="mail"&&<section id="mail-panel" role="tabpanel" aria-labelledby="mail-tab" className={styles.panel}><SystemMailSettings /></section>}
          <section
            id="account-panel"
            role="tabpanel"
            aria-labelledby="account-tab"
            hidden={tab !== "account"}
            className={styles.panel}
          >
            <h2>เปลี่ยนรหัสผ่าน</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const d = new FormData(e.currentTarget);
                run({
                  action: "changePassword",
                  currentPassword: d.get("current"),
                  password: d.get("password"),
                });
              }}
            >
              <label>
                รหัสผ่านเดิม
                <input
                  name="current"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              <label>
                รหัสผ่านใหม่ อย่างน้อย 12 ตัวอักษร
                <input
                  name="password"
                  type="password"
                  minLength={12}
                  maxLength={256}
                  autoComplete="new-password"
                  required
                />
              </label>
              <button disabled={busy}>เปลี่ยนรหัสผ่าน</button>
            </form>
            {!me.self.must_change && <>
              <h2>อีเมลสำหรับกู้คืนบัญชี</h2>
              <p>ใช้อีเมลที่คุณเข้าถึงได้ เมื่อลืมรหัสผ่าน ให้กด “ลืมรหัสผ่าน” ในหน้าเข้าสู่ระบบเพื่อรับลิงก์ตั้งรหัสใหม่</p>
              <p>หลังบันทึกอีเมล คุณต้องเข้าสู่ระบบใหม่</p>
              <form onSubmit={event => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                if (String(values.get("email")).trim().toLowerCase() !== String(values.get("confirmEmail")).trim().toLowerCase()) {
                  setMsg("อีเมลทั้งสองช่องไม่ตรงกัน"); return;
                }
                run({ action: "setRecoveryEmail", email: values.get("email"), currentPassword: values.get("currentPassword") });
              }}>
                <label>อีเมลสำหรับกู้คืนบัญชี<input name="email" type="email" autoComplete="email" defaultValue={me.self.email || ""} maxLength={255} required /></label>
                <label>ยืนยันอีเมล<input name="confirmEmail" type="email" autoComplete="off" maxLength={255} required /></label>
                <label>รหัสผ่านปัจจุบัน<input name="currentPassword" type="password" autoComplete="current-password" maxLength={256} required /></label>
                <button disabled={busy}>บันทึกอีเมลกู้คืนบัญชี</button>
              </form>
            </>}
          </section>
          {!me.self.must_change &&
            ["admin", "editor"].includes(me.role) &&
            tab === "banks" && (
              <section
                id="banks-panel"
                role="tabpanel"
                aria-labelledby="banks-tab"
                className={styles.panel}
              >
                <BankSettings />
              </section>
            )}
          {!me.self.must_change && me.role === "admin" && tab === "line" && (
            <section
              id="line-panel"
              role="tabpanel"
              aria-labelledby="line-tab"
              className={styles.panel}
            >
              <LineSettings embedded />
            </section>
          )}
          {!me.self.must_change &&
            me.role === "admin" &&
            tab === "flowaccount" && (
              <section
                id="flowaccount-panel"
                role="tabpanel"
                aria-labelledby="flowaccount-tab"
                className={styles.panel}
              >
                <FlowAccountSettings />
              </section>
            )}
          {!me.self.must_change && (
            <p>
              <a href="/">ไปหน้ารับสินค้า</a>
            </p>
          )}
          {me.role === "admin" &&
            !me.self.must_change &&
            tab === "employees" && (
              <section
                id="employees-panel"
                role="tabpanel"
                aria-labelledby="employees-tab"
                className={styles.panel}
              >
                <h2>สร้างบัญชีพนักงาน</h2>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const d = new FormData(e.currentTarget);
                    run({
                      action: "create",
                      username: d.get("username"),
                      displayName: d.get("name"),
                      password: d.get("password"),
                      role: d.get("role"),
                    });
                    e.currentTarget.reset();
                  }}
                >
                  <label>
                    ชื่อผู้ใช้ (a-z, 0-9, จุด, ขีด)
                    <input
                      name="username"
                      pattern="[a-z0-9._-]{3,40}"
                      required
                    />
                  </label>
                  <label>
                    ชื่อพนักงาน
                    <input name="name" required maxLength={100} />
                  </label>
                  <label>
                    รหัสผ่านชั่วคราว
                    <input
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={256}
                      required
                    />
                  </label>
                  <label>
                    สิทธิ์
                    <select name="role">
                      <option value="editor">ผู้กรอก</option>
                      <option value="sender">ผู้ส่ง</option>
                      <option value="admin">ผู้ดูแล</option>
                    </select>
                  </label>
                  <button disabled={busy}>สร้างบัญชี</button>
                </form>
                <h2>พนักงาน</h2>
                {users.map((u) => (
                  <section
                    key={u.identity}
                    style={{ padding: 16, borderBottom: "1px solid #ddd" }}
                  >
                    <b>
                      {u.display_name} · {u.username}
                    </b>
                    <p>
                      {u.role} · {u.active ? "เปิดใช้งาน" : "ปิดใช้งาน"}
                    </p>
                    <form
                      key={`${u.identity}-${u.can_review}-${u.can_approve}`}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const d = new FormData(e.currentTarget);
                        run({
                          action: "reviewPermissions",
                          identity: u.identity,
                          canReview: d.has("canReview"),
                          canApprove: d.has("canApprove"),
                          reason: d.get("reason"),
                        });
                      }}
                    >
                      <p>
                        สิทธิ์ตรวจทานแยกจากสิทธิ์ส่ง ผู้มี approver
                        อนุมัติร่างของตัวเองได้
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          name="canReview"
                          defaultChecked={u.can_review}
                        />{" "}
                        reviewer · ตรวจทานและตีกลับ
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          name="canApprove"
                          defaultChecked={u.can_approve}
                        />{" "}
                        approver · อนุมัติพร้อมส่งและตีกลับ
                      </label>
                      <label>
                        เหตุผลเปลี่ยนสิทธิ์
                        <input name="reason" required maxLength={1000} />
                      </label>
                      <button disabled={busy || !u.active}>
                        บันทึกสิทธิ์ตรวจทาน
                      </button>
                    </form>
                    {u.username !== me.self.username && (
                      <>
                        <button
                          disabled={busy || !u.active}
                          onClick={() => {
                            if (confirm("ปิดบัญชี " + u.username + "?"))
                              run({ action: "disable", identity: u.identity });
                          }}
                        >
                          ปิดบัญชี
                        </button>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const d = new FormData(e.currentTarget);
                            run({
                              action: "reset",
                              identity: u.identity,
                              password: d.get("password"),
                            });
                            e.currentTarget.reset();
                          }}
                        >
                          <label>
                            รหัสผ่านชั่วคราวใหม่
                            <input
                              name="password"
                              type="password"
                              minLength={12}
                              required
                              autoComplete="new-password"
                            />
                          </label>
                          <button disabled={busy}>รีเซ็ตรหัสผ่าน</button>
                        </form>
                      </>
                    )}
                  </section>
                ))}
              </section>
            )}
          <button onClick={() => signOut({ callbackUrl: "/login" })}>
            ออกจากระบบ
          </button>
        </>
      )}
      <p>
        <a href="/login">กลับไปเข้าสู่ระบบ</a>
      </p>
    </main>
  );
}
