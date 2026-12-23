"use client";
import ReceiptPrint from "./ReceiptPrint";
import ReceiptListDate from "./ReceiptListDate";
import ReceiptExportActions from "./ReceiptExportActions";
import type { ReceiptPrintSettings } from "@/lib/receipt-print-settings";
import DailyReport from "./DailyReport";
import Decimal from "decimal.js";
import { useEffect, useState } from "react";
import { useKeyboardViewport } from "./useKeyboardViewport";
import { signIn, signOut } from "next-auth/react";
import type { Draft, Receipt, Supplier, Product, Actor } from "@/lib/model";
import { calculate } from "@/lib/money";
import { paymentIssues, paymentProblem } from "@/lib/payment-readiness";
import { safeReturnPath } from "@/lib/safe-return-path";
import { formatMoney, formatQuantity } from "@/lib/format-money";
import { excludedFromReport, flowStatusNames, receiptStatusKey, receiptStatusLabel } from "@/lib/receipt-status";
const blank = (defaultBuyer="ทิพสุคนธ์ สิงคะกุล"): Draft => ({
  supplierId: "",
  buyer: defaultBuyer,
  date: new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date()),
  reference: "",
  notes: "",
  warehouse: "",
  po: "",
  vatMode: "none",
  discount: "0",
  items: [],
});
const labels: Record<string, string> = {
  draft: "ฉบับร่าง · ยังไม่ส่งเข้า FlowAccount",
  pending_review: "รอตรวจทาน",
  approved: "อนุมัติพร้อมส่ง",
  submitting: "กำลังส่ง",
  synced: "สร้างเอกสารแล้ว",
  failed: "ส่งไม่สำเร็จ",
  unknown: "รอตรวจสอบ · ห้ามส่งซ้ำ",
  cancelled: "ยกเลิกใน FlowAccount",
  deleted: "ลบใน FlowAccount",
};
async function api(path: string, method = "GET", body?: unknown) {
  const res = await fetch("/api/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "เกิดข้อผิดพลาด");
  return data;
}
export default function Workspace() {
  const [printSettings, setPrintSettings] = useState<ReceiptPrintSettings | null>(null);
  const [focusedPrice, setFocusedPrice] = useState<number | null>(null);
  const [focusedQuantity, setFocusedQuantity] = useState<number | null>(null);
  const [priceInput, setPriceInput] = useState("");
  const [tab, setTab] = useState<"receipts" | "report">("receipts");
  const [me, setMe] = useState<
      | (Actor & {
          mode: string;
          defaultBuyer?: string;
          catalogEnvironment: string;
          submissionEnabled: boolean;
        })
      | null
    >(null),
    [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [receipts, setReceipts] = useState<Receipt[]>([]),
    [suppliers, setSuppliers] = useState<Supplier[]>([]),
    [products, setProducts] = useState<Product[]>([]),
    [syncedAt, setSyncedAt] = useState(""),
    [selected, setSelected] = useState<Receipt | null>(null),
    [draft, setDraft] = useState<Draft>(blank),
    [editing, setEditing] = useState(false),
    [dirty, setDirty] = useState(false),
    [review, setReview] = useState(false),
    [q, setQ] = useState(""),
    [filter, setFilter] = useState(""),
    [search, setSearch] = useState(""),
    [supplierSearch, setSupplierSearch] = useState(""),
    [catalogLoading, setCatalogLoading] = useState(false),
    [catalogProgress, setCatalogProgress] = useState(""),
    [catalogError, setCatalogError] = useState(""),
    [history, setHistory] = useState<
      {
        actor: string;
        action: string;
        created_at: string;
        detail?: { flowStatus?: string; code?: string; reason?: string };
      }[]
    >([]),
    [reviewReason, setReviewReason] = useState(""),
    [flowId, setFlowId] = useState("");
  useKeyboardViewport(editing);
  const canEdit = !me || ["editor", "admin"].includes(me.role);
  const editable =
    canEdit &&
    (!selected ||
      ["draft", "failed", "approved", "pending_review"].includes(
        selected.status,
      ));
  const viewingReview =
    review ||
    (!!selected && ["pending_review", "approved"].includes(selected.status));
  const supplierMatches = suppliers.filter((s) =>
    (s.name + " " + s.taxId)
      .toLowerCase()
      .includes(supplierSearch.trim().toLowerCase()),
  );
  const productMatches = products.filter((p) =>
    (p.name + " " + p.code + " " + p.unit)
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const supplier =
    suppliers.find((s) => s.id === draft.supplierId) || selected?.body.supplier;
  let totals: ReturnType<typeof calculate> | null;
  try {
    totals = calculate(draft);
  } catch {
    totals = null;
  }
  const bank = draft.bank ?? supplier?.bank;
  const bankIssues = paymentIssues(bank, totals?.total);
  const paymentIncomplete = bankIssues.length > 0;
  function changeSupplier(id: string) {
    const selectedSupplier = suppliers.find(s => s.id === id);
    change({ supplierId: id, customerPhone: selectedSupplier?.phone || "", bank: selectedSupplier?.bank ?? { name: "", accountName: "", accountNumber: "", branch: "" } });
  }
  function fixPaymentDetails() {
    setReview(false);
    requestAnimationFrame(() => {
      const first = bankIssues[0]?.field;
      const target = document.getElementById(first === "amount" ? "receipt-payment-details" : "receipt-bank-" + first);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      target?.focus();
    });
  }
  function change(p: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...p }));
    setDirty(true);
    setReview(false);
    setMessage("ยังไม่ได้บันทึก");
  }
  function adjustQuantity(index: number, step: number) {
    const item = draft.items[index];
    if (!/^\d{1,9}(\.\d{1,4})?$/.test(item.quantity)) return;
    const next = new Decimal(item.quantity).plus(step);
    if (next.lte(0) || next.gt(999999999)) return;
    change({ items: draft.items.map((v, k) => k === index ? { ...v, quantity: next.toFixed() } : v) });
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function loadList() {
    setReceipts(
      await api("receipts?q=" + encodeURIComponent(q) + "&status=" + filter),
    );
  }
  async function deleteDraft(d: Receipt) {
    if (!confirm(`ลบฉบับร่าง ${d.body.reference || "ใบรับสินค้า"} หรือไม่?`)) return;
    await run(async () => {
      await api("receipts/" + d.id, "DELETE", { version: d.version });
      if (selected?.id === d.id) {
        setSelected(null); setDraft(blank(me?.defaultBuyer)); setEditing(false); setDirty(false); setReview(false); setHistory([]);
      }
      setMessage("ลบฉบับร่างแล้ว");
      await loadList();
    });
  }
  async function loadMasters(refresh = false) {
    setCatalogLoading(true);
    setCatalogError("");
    try {
      let c = await api(
        "masters",
        refresh ? "POST" : "GET",
        refresh ? {} : undefined,
      );
      const showCached = (data: typeof c) => {
        setSuppliers(data.suppliers);
        setProducts(data.products);
        setSyncedAt(data.syncedAt || "");
      };
      showCached(c);
      while (c.loading) {
        setCatalogProgress(
          `${c.progress?.kind === "contacts" ? "ผู้ติดต่อ" : "สินค้า"} · โหลดแล้ว ${c.progress?.loaded ?? 0}${c.progress?.total === undefined ? "" : " / " + c.progress.total} รายการ`,
        );
        await new Promise((resolve) =>
          setTimeout(resolve, c.retryAfterMs || 3500),
        );
        c = await api("masters");
        showCached(c);
      }
      setCatalogProgress("");
      if (c.warning) setCatalogError(c.warning);
      else if (refresh) setMessage(`อัพเดทผู้จัดจำหน่ายสำเร็จ ${c.suppliers.length} รายการ`);
      setSuppliers(c.suppliers);
      setProducts(c.products);
      setSyncedAt(c.syncedAt);
    } catch (e) {
      setCatalogError(
        e instanceof Error
          ? e.message
          : "โหลดผู้จำหน่ายและสินค้าไม่ได้ กรุณาตรวจการเชื่อมต่อแล้วลองใหม่",
      );
    } finally {
      setCatalogLoading(false);
    }
  }
  useEffect(() => {
    api("me")
      .then(async (a) => {
        setMe(a);
        if(a.defaultBuyer)setDraft(current=>({...current,buyer:a.defaultBuyer}));
        setReady(true);
        const receiptId = new URLSearchParams(window.location.search).get("receipt");
        await Promise.all([api("settings/receipts").then(c => setPrintSettings(c.settings)), loadList(), loadMasters(), receiptId ? open({ id: receiptId }) : Promise.resolve()]);
      })
      .catch((e) => setError(e.message))
      .finally(() => setReady(true));
  }, []); // initial authenticated load
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);
  useEffect(() => {
    if (
      !selected ||
      (selected.status !== "submitting" &&
        !["queued", "running"].includes(selected.submission_job?.status || ""))
    )
      return;
    const timer = setInterval(() => {
      api("receipts/" + selected.id)
        .then((d) => { if (d.status === "synced") finishSubmission(d); else setSelected(d); })
        .catch((e) => setError(e.message));
    }, 3000);
    return () => clearInterval(timer);
  }, [selected]);
  useEffect(() => {
    if (editing || !receipts.some(d => d.status === "submitting" || ["queued", "running"].includes(d.submission_job?.status || ""))) return;
    let active = true;
    const timer = setInterval(() => {
      api("receipts?q=" + encodeURIComponent(q) + "&status=" + filter)
        .then(d => { if (active) setReceipts(d); })
        .catch(e => { if (active) setError(e.message); });
    }, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [editing, receipts, q, filter]);
  useEffect(() => {
    if (!selected || selected.auto_payment_job?.state !== "queued" || dirty) return;
    let active = true;
    const id = selected.id;
    const timer = setInterval(() => {
      api("receipts/" + id).then(d => {
        if (active) setSelected(current => current?.id === id ? d : current);
      }).catch(e => { if (active) setError(e.message); });
    }, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [selected?.id, selected?.auto_payment_job?.state, dirty]);
  function returnToList() {
    setSelected(null); setDraft(blank(me?.defaultBuyer)); setEditing(false); setDirty(false); setReview(false); setSupplierSearch(""); setSearch(""); setHistory([]); setTab("receipts");
  }
  async function sendDocument() {
    const problem = paymentProblem(bank, totals?.total);
    if (problem) { fixPaymentDetails(); throw new Error(problem); }
    let current = selected;
    if (dirty || !current) current = await save();
    let d;
    try {
      d = await api("receipts/" + current.id + "/submit", "POST", { version: current.version, environment: me!.catalogEnvironment });
    } catch (e) {
      try { setSelected(await api("receipts/" + current.id)); } catch {}
      throw e;
    }
    if (d.status === "synced") { finishSubmission(d); return; }
    if (["queued", "running"].includes(d.submission_job?.status || "") || d.status === "submitting") {
      returnToList(); setQ(""); setFilter("");
      setMessage("รับงานส่ง " + d.body.reference + " แล้ว · ระบบกำลังส่งเบื้องหลัง ไม่ต้องส่งซ้ำ");
      setReceipts(await api("receipts?q=&status="));
      return;
    }
    setSelected(d); setReview(false); setMessage(receiptStatusLabel(d));
  }
  function finishSubmission(d: Receipt) {
    setSelected(null); setDraft(blank(me?.defaultBuyer)); setEditing(false); setDirty(false); setReview(false); setSupplierSearch(""); setSearch(""); setHistory([]);
    setMessage("ส่งเข้า FlowAccount สำเร็จ: " + d.flow_number + " · ไม่ต้องส่งซ้ำ");
    void loadList().catch((e) => setError(e.message));
  }
  async function open(d: Pick<Receipt, "id">) {
    if (dirty && !confirm("มีข้อมูลยังไม่บันทึก ต้องการออกหรือไม่?")) return;
    const receiptPath = "receipts/" + encodeURIComponent(d.id);
    const fresh = await api(receiptPath);
    setSelected(fresh);
    setDraft({ ...fresh.body, buyer: ["draft", "failed", "approved", "pending_review"].includes(fresh.status) ? (me?.defaultBuyer||"ทิพสุคนธ์ สิงคะกุล") : fresh.body.buyer });
    setEditing(true);
    setDirty(false);
    setReview(false);
    setMessage("เปิดข้อมูลที่บันทึกบนเซิร์ฟเวอร์แล้ว");
    setHistory(await api(receiptPath + "/history"));
  }
  async function save() {
    const d = await api(
      selected ? "receipts/" + selected.id : "receipts",
      selected ? "PUT" : "POST",
      selected ? { draft, version: selected.version } : draft,
    );
    setSelected(d);
    setDraft(d.body);
    setDirty(false);
    setMessage("บันทึกบนเซิร์ฟเวอร์แล้ว");
    await loadList();
    return d as Receipt;
  }
  const feedback = (
    <div className="workspace-feedback">
      <p className="error" role="alert">{error}</p>
      <p role="status">{message}</p>
    </div>
  );
  if (!ready)
    return (
      <main className="document-workspace">
        <h1>CK Recycle</h1>
        <p role="status">กำลังเปิดระบบ…</p>
      </main>
    );
  if (!me)
    return (
      <main className="login">
        <div className="card">
          <small>CK RECYCLE</small>
          <h1>รับสินค้าอย่างเป็นระบบ</h1>
          <p>เข้าสู่ระบบด้วยบัญชีที่ได้รับสิทธิ์จากผู้ดูแล</p>
          <p role="alert" className="error">
            {error}
          </p>
          <a href={"/login?returnTo=" + encodeURIComponent(typeof window === "undefined" ? "/" : safeReturnPath(window.location.pathname + window.location.search))}>ชื่อผู้ใช้และรหัสผ่าน</a>
          <a href="/account">เปลี่ยนรหัสผ่าน / จัดการพนักงาน</a>
          <button className="primary" onClick={() => signIn(undefined, { callbackUrl: safeReturnPath(window.location.pathname + window.location.search) })}>
            เข้าสู่ระบบ
          </button>
        </div>
      </main>
    );
  return (
    <>
      <aside className="workspace-sidebar" aria-label="แถบเมนูหลัก">
        <a className="sidebar-brand" href="/" aria-label="CK Recycle หน้าหลัก"><span>CK</span><strong>RECYCLE</strong></a>
        <nav className="sidebar-nav" aria-label="เมนูระบบ">
          <button onClick={() => {
            if (dirty && !confirm("มีข้อมูลยังไม่บันทึก ต้องการออกหรือไม่?")) return;
            window.location.assign(me.role === "admin" ? "/payments" : "/payments/mine");
          }}>
            <span aria-hidden="true">฿</span>
            <span>รายการจ่ายเงิน</span>
          </button>
          <button aria-current={tab === "receipts" ? "page" : undefined} onClick={() => setTab("receipts")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 7 9-4 9 4v11l-9 4-9-4V7Zm0 0 9 4 9-4M12 11v11M7 5l10 5M9 15h6m-3-3v6" /></svg>
            <span>รับสินค้า</span>
          </button>
          <button aria-current={tab === "report" ? "page" : undefined} onClick={() => {
            if (dirty && !confirm("มีข้อมูลยังไม่บันทึก ต้องการออกหรือไม่?")) return;
            setDirty(false); setEditing(false); setMessage(""); setError(""); setTab("report");
          }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3v18h17M8 16v-5m5 5V6m5 10V9" /></svg>
            <span>Report · รายงาน</span>
          </button>
        </nav>
        <div className="sidebar-account">
          <button onClick={() => { if (dirty && !confirm("มีข้อมูลยังไม่บันทึก ต้องการออกหรือไม่?")) return; window.location.assign("/settings/receipts"); }}><span aria-hidden="true">▤</span><span>ตั้งค่าบิล</span></button>
          <a href="/account"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3Z" /><circle cx="12" cy="12" r="3" /></svg><span>ตั้งค่า</span></a>
          <button onClick={() => signOut()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v16h5m5-13 5 5-5 5m-6-5h13" /></svg><span>ออกจากระบบ</span></button>
        </div>
      </aside>
      <main className="document-workspace sidebar-workspace">
        <div className="heading">
          <div>
            <small>
              {me.mode === "mock"
                ? "โหมดทดสอบ · ไม่มีเอกสารจริง"
                : `FlowAccount ${me.catalogEnvironment === "production" ? "Production" : "Sandbox"} · ${me.submissionEnabled ? (me.catalogEnvironment === "production" ? "พร้อมส่งเอกสาร" : "เปิดส่ง Sandbox") : "ยังไม่เปิดส่ง"} · ร่างเก็บบน staging`}
            </small>
            <h1>{tab === "report" ? "Report · รายงานรายวัน" : editing ? "รับสินค้าเข้าคลัง" : "รายการใบรับสินค้า"}</h1>
          </div>
          <span className="badge">{me.role}</span>
        </div>
        {tab === "report" ? <DailyReport onOpen={(receipt) => { run(async () => { await open(receipt); setTab("receipts"); }); }} /> : <>
        <button
          type="button"
          disabled={busy || catalogLoading}
          aria-busy={catalogLoading}
          onClick={() => run(() => loadMasters(true))}
        >
          {catalogLoading ? "กำลังอัพเดทผู้จัดจำหน่าย…" : "อัพเดทผู้จัดจำหน่าย"}
        </button>
        {catalogLoading && (
          <p role="status">
            กำลังโหลดผู้จำหน่ายและสินค้าจาก{" "}
            {me.mode === "mock" ? "Mock" : "FlowAccount"}… {catalogProgress}
          </p>
        )}
        {catalogError && (
          <div className="card error" role="alert">
            <p>{catalogError}</p>
            {syncedAt && (
              <p>
                กำลังแสดงข้อมูลที่โหลดสำเร็จครั้งก่อน อาจยังไม่ใช่ข้อมูลล่าสุด
              </p>
            )}
            <button
              disabled={busy || catalogLoading}
              onClick={() => run(() => loadMasters(true))}
            >
              ลองใหม่
            </button>
          </div>
        )}
        {!catalogLoading &&
          !catalogError &&
          syncedAt &&
          (!suppliers.length || !products.length) && (
            <p className="card" role="status">
              FlowAccount ตอบกลับสำเร็จ แต่
              {!suppliers.length ? "ไม่มีผู้จำหน่าย" : ""}
              {!suppliers.length && !products.length ? "และ" : ""}
              {!products.length ? "ไม่มีสินค้า" : ""}
              ในบัญชีนี้ กรุณาตรวจข้อมูล FlowAccount แล้วกดอัปเดตข้อมูล
              ไม่มีการใช้ข้อมูลจำลองแทน
            </p>
          )}
        {!editing ? (
          <>
            <section className="card">
              <div className="fields">
                <label>
                  ค้นหาผู้จำหน่าย / ผู้ทำรายการ / เลขเอกสาร
                  <input value={q} onChange={(e) => setQ(e.target.value)} />
                </label>
                <label>
                  สถานะ
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="">ทั้งหมด</option>
                    {Object.entries(labels).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="actions">
                <button disabled={busy} onClick={() => run(loadList)}>
                  ค้นหา
                </button>
                <button
                  className="primary"
                  onClick={() => {
                    setSelected(null);
                    setDraft(blank(me?.defaultBuyer));
                    setReview(false);
                    setSupplierSearch("");
                    setSearch("");
                    setError("");
                    setEditing(true);
                    setHistory([]);
                    setMessage("");
                    setDirty(false);
                  }}
                >
                  ＋ สร้างใบรับสินค้า
                </button>
              </div>
            </section>
            {receipts.length === 0 ? (
              <p>ยังไม่มีเอกสารที่ตรงกับการค้นหา</p>
            ) : (
              <section className="receipt-list" aria-label="รายการใบรับสินค้า">
                <div className="receipt-list-heading" aria-hidden="true">
                  <span>เลขเอกสาร / ผู้จำหน่าย</span><span>สถานะ</span><span>วันที่เอกสาร</span><span>ยอดรวม</span>
                </div>
                {receipts.map((d) => (
                <div key={d.id} className="receipt-list-entry">
                <button
                  className="card receipt"
                  onClick={() => run(() => open(d))}
                >
                  <span className={"badge " + receiptStatusKey(d)}>
                    {receiptStatusLabel(d)}
                  </span>
                  <h2 className="receipt-number">
                    {d.flow_number || d.body.reference || "ใบรับสินค้าใหม่"}
                  </h2>
                  <p className="receipt-party">
                    {d.body.supplier.name} · {d.body.buyer}
                  </p>
                  <ReceiptListDate date={d.body.date} createdAt={d.created_at} />
                  <b className="receipt-total">{formatMoney(d.totals.total)} ฿{excludedFromReport(d) && <small> · ไม่นับรายงาน</small>}</b>
                </button>
                {canEdit && d.status === "draft" && <button className="delete draft-delete" disabled={busy} onClick={() => void deleteDraft(d)} aria-label={`ลบฉบับร่าง ${d.body.reference}`}>ลบฉบับร่าง</button>}
                </div>
                ))}
              </section>
            )}
          </>
        ) : (
          <>
            <button
              onClick={() => {
                if (!dirty || confirm("ออกโดยไม่บันทึกหรือไม่?")) {
                  setEditing(false);
                  setReview(false);
                  setDirty(false);
                  run(loadList);
                }
              }}
            >
              ← รายการทั้งหมด
            </button>
            <p>
              <span className={"badge " + selected?.status}>
                {selected ? receiptStatusLabel(selected) : "ฉบับร่างใหม่"}
              </span>{" "}
              {selected?.flow_number}

            </p>
            {canEdit && selected?.status === "draft" && <button className="delete" disabled={busy} onClick={() => void deleteDraft(selected)}>ลบฉบับร่าง</button>}
            {selected && printSettings && <ReceiptPrint receipt={selected} settings={printSettings} supplier={suppliers.find((s) => s.id === selected.body.supplierId)} />}
            {selected?.status === "unknown" && (
              <div className="error card">
                ไม่ทราบว่า FlowAccount สร้างเอกสารแล้วหรือไม่
                ห้ามสร้างใหม่หรือส่งซ้ำ ให้ผู้ดูแลตรวจสอบ
                {me.role === "admin" && me.mode === "live" && (
                  <>
                    <label>
                      FlowAccount document ID ที่ตรวจพบ
                      <input
                        value={flowId}
                        onChange={(e) => setFlowId(e.target.value)}
                        inputMode="numeric"
                      />
                    </label>
                    <button
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          setSelected(
                            await api(
                              "receipts/" + selected.id + "/reconcile",
                              "POST",
                              { flowId },
                            ),
                          );
                          setHistory(
                            await api("receipts/" + selected.id + "/history"),
                          );
                        })
                      }
                    >
                      ตรวจเทียบเอกสารและยืนยันผล
                    </button>
                  </>
                )}
              </div>
            )}
            {selected?.status === "synced" && selected.flow_id && <section className="card flow-status-panel" aria-label="สถานะจาก FlowAccount">
              <button disabled={busy} onClick={() => run(async () => {
                const fresh = await api("receipts/" + selected.id + "/refresh-status", "POST", { version: selected.version });
                setSelected(fresh);
                setMessage("ตรวจสอบสถานะแล้ว: " + receiptStatusLabel(fresh));
                await loadList();
                setHistory(await api("receipts/" + selected.id + "/history"));
              })}>ตรวจสอบสถานะจาก FlowAccount</button>
              <p>{excludedFromReport(selected) ? "เอกสารยกเลิก/ลบแล้ว · ไม่นับยอดเงินและจำนวนสินค้าในรายงาน" : selected.flow_status_name ? "สถานะ FlowAccount: " + (flowStatusNames[selected.flow_status_name] || selected.flow_status_name) : "ยังไม่ได้ตรวจสถานะล่าสุดจาก FlowAccount"}</p>
              {selected.flow_checked_at && <small>ตรวจสอบล่าสุด: {new Date(selected.flow_checked_at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })}</small>}
            </section>}
            {review && editable && <div className="card" role="status">อยู่ในโหมดตรวจทาน จึงยังแก้ไขหรือลบสินค้าไม่ได้ <button type="button" disabled={busy} onClick={() => setReview(false)}>แก้ไขรายการสินค้า</button></div>}
            {!editable && <p className="note">เอกสารนี้แก้ไขไม่ได้ตามสถานะหรือสิทธิ์ผู้ใช้ จึงไม่สามารถลบสินค้าได้</p>}
            <div>
              <div className="layout stacked-document order-pos">
                <aside>
                  <section className="card supplier-details">
                  <fieldset className="edit-controls" disabled={busy || !editable || review}>
                    <h2>ข้อมูลผู้จำหน่าย / ผู้ทำรายการ</h2>
                    <label>
                      ค้นหาผู้จำหน่าย
                      <input
                        value={supplierSearch}
                        onChange={(e) => setSupplierSearch(e.target.value)}
                      />
                    </label>
                    {supplierSearch.trim() && <div className="supplier-suggestions" aria-label="ผลการค้นหาผู้จำหน่าย">
                      {supplierMatches.slice(0, 30).map((s) => <button type="button" key={s.id} onClick={() => { changeSupplier(s.id); setSupplierSearch(""); }}>{s.name}{s.taxId ? " · " + s.taxId : ""}</button>)}
                    </div>}
                    <label>
                      ผู้จำหน่าย
                      <select
                        aria-label="ผู้จำหน่าย"
                        disabled={catalogLoading && suppliers.length === 0}
                        value={draft.supplierId}
                        onChange={(e) => changeSupplier(e.target.value)}
                      >
                        <option value="">เลือกผู้จำหน่าย</option>
                        {suppliers
                          .filter(
                            (s) =>
                              s.id === draft.supplierId ||
                              supplierMatches.includes(s),
                          )
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    {!catalogLoading &&
                      !catalogError &&
                      !supplierMatches.length && (
                        <p role="status">ไม่พบผู้จำหน่ายที่ตรงกับการค้นหา</p>
                      )}
                    {supplier && (
                      <p className="note supplier-summary">
                        {[supplier.address, supplier.zip].filter(Boolean).join(" ")}
                        {(supplier.address || supplier.zip) && " · "}
                        เลขภาษี: {supplier.taxId || "ไม่ระบุ"} ·{" "}
                        {supplier.branch || "ไม่ระบุสาขา"} {supplier.branchCode}
                      </p>
                    )}
                    <label>
                      เบอร์โทรศัพท์ลูกค้า
                      <input type="tel" maxLength={50} placeholder="-" value={draft.customerPhone ?? supplier?.phone ?? ""} onChange={e => change({ customerPhone: e.target.value })} />
                    </label>
                    <label>
                      ผู้ทำรายการ
                      <input value={draft.buyer} readOnly aria-readonly="true" />
                    </label>
                    <div className="fields">
                      <label>
                        วันที่รับ
                        <input
                          type="date"
                          value={draft.date}
                          onChange={(e) => change({ date: e.target.value })}
                        />
                      </label>
                      <label>
                        เลขบิล / เลขที่อ้างอิง
                        <input
                          placeholder="สร้างอัตโนมัติเมื่อบันทึก"
                          value={draft.reference}
                          readOnly
                          aria-readonly="true"
                        />
                      </label>
                    </div>
                  </fieldset>
                  </section>

                  {(draft.supplierId || selected) && <section className="card receipt-payment-details" id="receipt-payment-details" tabIndex={-1} aria-label="บัญชีสำหรับโอนเงิน">
                    <h2>บัญชีสำหรับโอนเงิน</h2>
                    <p className="note">ตรวจสอบบัญชีผู้รับก่อนส่ง ข้อมูลที่แก้ไขจะใช้กับบิลนี้</p>
                    {paymentIncomplete && <div className="payment-validation" role="alert">
                      <strong>{selected?.status === "synced" ? "ยังสร้างรายการรอโอนไม่ได้" : "กรุณาแก้ไขข้อมูลก่อนส่งเข้า FlowAccount"}</strong>
                      <ul>{bankIssues.map(issue => <li key={issue.field}>{issue.message}</li>)}</ul>
                    </div>}
                    <fieldset disabled={busy || !editable || review}>
                      {([
                        { field: "accountName", label: "ชื่อบัญชีผู้รับ", maxLength: 200 },
                        { field: "name", label: "ธนาคาร", maxLength: 100 },
                        { field: "accountNumber", label: "เลขบัญชี", maxLength: 20 },
                      ] as const).map(({ field, label, maxLength }) => {
                        const issue = bankIssues.find(i => i.field === field);
                        return <label key={field} htmlFor={"receipt-bank-" + field}>
                          {label} <span aria-hidden="true">*</span>
                          <input id={"receipt-bank-" + field} value={bank?.[field] ?? ""} maxLength={maxLength}
                            inputMode={field === "accountNumber" ? "numeric" : "text"}
                            aria-required="true" aria-invalid={Boolean(issue)} aria-describedby={issue ? "receipt-bank-error-" + field : undefined}
                            onChange={e => change({ bank: { name: "", accountName: "", accountNumber: "", branch: "", ...bank, [field]: e.target.value } })} />
                          {issue && <small className="payment-field-error" id={"receipt-bank-error-" + field}>{issue.message}</small>}
                        </label>;
                      })}
                    </fieldset>
                    {review && editable && paymentIncomplete && <button type="button" onClick={fixPaymentDetails}>แก้ไขข้อมูลบัญชี</button>}
                  </section>}

                  </aside>
                <section className="product-catalog">
                  <div className="card">
                    <div className="row catalog-heading">
                      <div className="catalog-actions">
                        <h2>เลือกสินค้า</h2>
                      </div>
                      <span className="badge">{productMatches.length} รายการ</span>
                    </div>
                    <fieldset disabled={busy || !editable || review}>
                    <label>
                      ค้นหาชื่อ / รหัสสินค้า
                      <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </label>
                    <div className="results product-grid">
                      {productMatches.slice(0, 50).map((p) => (
                        <button
                          key={p.id}
                          disabled={catalogLoading && suppliers.length === 0}
                          onClick={() =>
                            change({
                              items: [
                                ...draft.items,
                                {
                                  productId: p.id,
                                  quantity: "1",
                                  price: p.price,
                                },
                              ],
                            })
                          }
                        >
                          <span className="product-symbol" aria-hidden="true">{p.name.slice(0, 2)}</span>
                          <strong>{p.name} ＋</strong>
                          <small>
                            {p.code} · {p.unit} · {formatMoney(p.price)} ฿
                          </small>
                        </button>
                      ))}
                    </div>
                    {productMatches.length > 50 && (
                      <p>
                        แสดง 50 จาก {productMatches.length} รายการ
                        กรุณาค้นหาชื่อหรือรหัสเพื่อจำกัดผลลัพธ์
                      </p>
                    )}
                    {!catalogLoading &&
                      !catalogError &&
                      !productMatches.length && (
                        <p role="status">ไม่พบสินค้าที่ตรงกับการค้นหา</p>
                      )}
                    <small>
                      ข้อมูลล่าสุด{" "}
                      {syncedAt
                        ? new Date(syncedAt).toLocaleString("th-TH")
                        : "—"}
                    </small>
                    <button type="button" disabled={busy || catalogLoading} onClick={() => run(() => loadMasters(true))}>
                      อัปเดตข้อมูลจาก{" "}
                      {me.mode === "mock" ? "Mock" : "FlowAccount"}
                    </button>
                    </fieldset>
                  </div>
                </section>
                <section className="order-cart card">
                  <fieldset disabled={busy || !editable || review}>
                  <div className="row"><h2>สินค้าที่รับ ({draft.items.length})</h2><span className="badge">CK APP</span></div>
                  <div className="cart-total" aria-live="polite"><span>ยอดสุทธิ</span><strong>{formatMoney(totals?.total || "0.00")} ฿</strong></div>
                  <div className="cart-options" aria-label="ภาษีและส่วนลด">
                      <label>
                        รูปแบบ VAT
                        <select
                          aria-label="รูปแบบ VAT"
                          value={draft.vatMode}
                          onChange={(e) =>
                            change({
                              vatMode: e.target.value as Draft["vatMode"],
                            })
                          }
                        >
                          <option value="exclusive">ราคาไม่รวม VAT 7%</option>
                          <option value="inclusive">ราคารวม VAT 7%</option>
                          <option value="none">ไม่มี VAT</option>
                        </select>
                      </label>
                      <label>
                        ส่วนลดทั้งเอกสาร (บาท)
                        <input
                          inputMode="decimal"
                          value={draft.discount}
                          onChange={(e) => change({ discount: e.target.value })}
                        />
                      </label>
                  </div>
                  <div className="cart-items" role="region" aria-label="รายการสินค้าที่เลือก" tabIndex={0}>
                  {!draft.items.length && <p className="cart-empty">ยังไม่มีรายการ<br /><small>แตะสินค้าเพื่อเพิ่มลงรายการ</small></p>}

                  {draft.items.map((item, i) => {
                    const p =
                      products.find((p) => p.id === item.productId) ||
                      selected?.body.items[i]?.product;
                    return (
                      <article className="cart-item" key={i}>
                        <div className="row">
                          <div>
                            <small>{p?.code}</small>
                            <h3>{i + 1}. {p?.name}</h3>
                            <small>หน่วย: {p?.unit}</small>
                          </div>
                          <button
                            type="button"
                            className="delete"
                            title="ลบรายการนี้ออกจากร่าง"
                            aria-label={"ลบสินค้า " + (i + 1)}
                            onClick={() =>
                              change({
                                items: draft.items.filter((_, k) => k !== i),
                              })
                            }
                          >
                            ×
                          </button>
                        </div>
                        <div className="fields">
                          <div className="quantity-control">
                            <label htmlFor={"quantity-" + i}>จำนวนรับ</label>
                            <div className="quantity-stepper">
                            <button type="button" aria-label={"ลดจำนวนสินค้า " + (i + 1)} disabled={!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 1} onClick={() => adjustQuantity(i, -1)}>−</button>
                            <input id={"quantity-" + i}
                              aria-label={"จำนวนรับ " + (i + 1)}
                              inputMode="decimal"
                              value={focusedQuantity === i ? item.quantity : formatQuantity(item.quantity)}
                              onFocus={() => setFocusedQuantity(i)}
                              onBlur={() => setFocusedQuantity(null)}
                              onChange={(e) =>
                                change({
                                  items: draft.items.map((v, k) =>
                                    k === i
                                      ? { ...v, quantity: e.target.value.replaceAll(",", "") }
                                      : v,
                                  ),
                                })
                              }
                            />
                            <button type="button" aria-label={"เพิ่มจำนวนสินค้า " + (i + 1)} disabled={!item.quantity || !Number.isFinite(Number(item.quantity)) || Number(item.quantity) >= 999999999} onClick={() => adjustQuantity(i, 1)}>+</button>
                            </div>
                          </div>
                          <label>
                            ราคา / หน่วย
                            <input
                              aria-label={"ราคา " + (i + 1)}
                              inputMode="decimal"
                              value={focusedPrice === i ? priceInput : formatMoney(item.price)}
                              onFocus={() => { setPriceInput(formatMoney(item.price).replaceAll(",", "")); setFocusedPrice(i); }}
                              onBlur={() => setFocusedPrice(null)}
                              onChange={(e) => {
                                const price = e.target.value.replaceAll(",", "");
                                setPriceInput(price);
                                change({
                                  items: draft.items.map((v, k) =>
                                    k === i
                                      ? { ...v, price }
                                      : v,
                                  ),
                                });
                              }}
                            />
                          </label>
                        </div>
                        <p className="amount">
                          รวมรายการ <b>{formatMoney(totals?.lines[i] || "—")} ฿</b>
                        </p>
                      </article>
                    );
                  })}
                  </div>
                  </fieldset>
                </section>
              {me.mode === "mock" && <section className="card order-tax"><fieldset disabled={busy || !editable || review}><h2>ข้อมูลเพิ่มเติม</h2>
                      {me.mode === "mock" && (
                        <label>
                          คลังสินค้า
                          <input
                            value={draft.warehouse}
                            onChange={(e) =>
                              change({ warehouse: e.target.value })
                            }
                          />
                        </label>
                      )}
                      {me.mode === "mock" && (
                        <label>
                          อ้างอิง PO
                          <input
                            value={draft.po}
                            onChange={(e) => change({ po: e.target.value })}
                          />
                        </label>
                      )}



                  </fieldset></section>}
<section className="card order-notes"><fieldset disabled={busy || !editable || review}><h2>หมายเหตุ</h2><label>
                        หมายเหตุ
                        <textarea
                          value={draft.notes}
                          onChange={(e) => change({ notes: e.target.value })}
                        />
                      </label></fieldset></section>
</div>
            </div>
            {viewingReview && selected && (
              <section className="card review">
                <h2>
                  {me.catalogEnvironment === "production"
                    ? "FlowAccount Production — สร้างเอกสารจริง"
                    : "ตรวจสอบก่อนส่ง"}
                </h2>
                <p>
                  Draft ID: {selected.id} · Environment:{" "}
                  {me.mode === "mock" ? "Mock" : me.catalogEnvironment} ·
                  version {selected.version}
                </p>
                <p>
                  สถานะหลังสร้าง: รออนุมัติ · ผู้ทำรายการส่งเป็น salesName
                  (ชื่อผู้สร้าง/พนักงานขาย ตาม mapping เดิม) · คลังและ PO ไม่ส่ง
                </p>
                <p>
                  ที่อยู่: {selected.body.supplier.address}{" "}
                  {selected.body.supplier.zip} · เลขภาษี:{" "}
                  {selected.body.supplier.taxId || "—"} · สาขา:{" "}
                  {selected.body.supplier.branch}{" "}
                  {selected.body.supplier.branchCode}
                </p>
                <p>
                  ครบกำหนด: {selected.body.date} · หมายเหตุ:{" "}
                  {selected.body.notes || "—"} · คลัง:{" "}
                  {selected.body.warehouse || "—"} · PO:{" "}
                  {selected.body.po || "—"}
                </p>
                <p>
                  {selected.body.supplier.name}
                  {" · contactId: "}
                  {selected.body.supplierId}
                  <br />
                  ผู้ทำรายการ: {selected.body.buyer}
                  <br />
                  วันที่: {selected.body.date} · อ้างอิง:{" "}
                  {selected.body.reference || "—"}
                </p>
                {selected.body.items.map((i, k) => (
                  <p key={k}>
                    {i.product.name} · {i.product.code} · product-list ID:{" "}
                    {i.product.id} · {formatQuantity(i.quantity)} {i.product.unit} × {formatMoney(i.price)} ={" "}
                    {formatMoney(selected.totals.lines[k])}
                  </p>
                ))}
                <div className="row">
                  <span>รวมสินค้า</span>
                  <b>{formatMoney(selected.totals.subtotal)}</b>
                </div>
                <div className="row">
                  <span>ส่วนลด</span>
                  <b>{formatMoney(selected.totals.discount)}</b>
                </div>
                <div className="row">
                  <span>
                    ฐานภาษี / VAT 7%{" "}
                    {selected.body.vatMode === "inclusive"
                      ? "รวมภาษี"
                      : selected.body.vatMode === "exclusive"
                        ? "ไม่รวมภาษี"
                        : "ไม่มี VAT"}
                  </span>
                  <b>
                    {formatMoney(selected.totals.taxable)} / {formatMoney(selected.totals.vat)}
                  </b>
                </div>
                <div className="row">
                  <span>ยอดสุทธิ</span>
                  <b>{formatMoney(selected.totals.total)} ฿</b>
                </div>
                <p className="note">
                  {me.mode === "mock"
                    ? "ยืนยันแล้วจะสร้างผลจำลองในฐานข้อมูลทดสอบ"
                    : me.submissionEnabled
                      ? `ยืนยันแล้วสร้างใบรับสินค้าใน ${me.catalogEnvironment} สถานะรออนุมัติ`
                      : "ตรวจทานเท่านั้น ยังไม่อนุญาตส่งเอกสาร"}
                </p>
                <button onClick={() => setReview(false)}>กลับไปหน้าร่าง</button>
              </section>
            )}
            {selected && (
              <details className="card">
                <summary>ประวัติผู้ทำรายการ</summary>
                <p>
                  สร้างโดย {selected.created_by} · แก้ไขล่าสุด{" "}
                  {selected.updated_by}
                </p>
                <button
                  onClick={() =>
                    run(async () =>
                      setHistory(
                        await api("receipts/" + selected.id + "/history"),
                      ),
                    )
                  }
                >
                  อัปเดตประวัติ
                </button>
                {history.map((h, i) => (
                  <p key={i}>
                    {new Date(h.created_at).toLocaleString("th-TH")} · {h.actor}{" "}
                    · {labels[h.action] || h.action}
                    {h.detail?.reason ? ` · เหตุผล: ${h.detail.reason}` : ""}
                    {h.detail?.flowStatus
                      ? ` · สถานะ FlowAccount: ${h.detail.flowStatus}`
                      : ""}
                    {h.detail?.code
                      ? " · ผลส่งไม่ชัดเจน ต้องตรวจใน FlowAccount ก่อนส่งซ้ำ"
                      : ""}
                  </p>
                ))}
              </details>
            )}
            {selected && selected.status === "synced" && (selected.flow_document_status ?? "active") === "active" &&
              (me.role === "admin" || (me.role === "editor" && selected.created_by === me.id)) && (
                <section className="card" aria-label="การจ่ายเงินของบิล">
                  <h2>การจ่ายเงิน</h2>
                  {selected.payment_request ? <>
                    <p>{selected.payment_request.paymentNo} · {({draft:"ฉบับร่าง",pending:"รอโอน",returned:"ส่งกลับแก้ไข",paid:"จ่ายแล้ว",cancelled:"ยกเลิก"} as Record<string,string>)[selected.payment_request.status] || selected.payment_request.status}</p>
                    <a href={"/payments/" + encodeURIComponent(selected.payment_request.id)}>เปิดรายการจ่ายเงิน</a>
                  </> : selected.auto_payment_job?.state === "queued" ? <p role="status">กำลังสร้างรายการรอโอนและเข้าคิวแจ้ง LINE อัตโนมัติ กรุณารอสักครู่</p> : <>
                    {selected.auto_payment_job?.state === "blocked" && <p role="alert">ยังสร้างรายการรอโอนอัตโนมัติไม่ได้: {selected.auto_payment_job.errorCode === "payment_details_incomplete" ? paymentIssues(selected.body.bank, selected.totals.total).map(i => i.message).join("; ") || "กรุณาตรวจข้อมูลผู้รับ บัญชี และยอดโอน" : "สถานะบิลไม่พร้อมสำหรับการจ่าย กรุณาตรวจสอบก่อน"}</p>}
                    <p>รายการที่ส่งเข้า FlowAccount สำเร็จหลังเปิดระบบนี้ จะสร้างรายการรอโอนให้อัตโนมัติ สำหรับบิลเดิมยังสร้างคำขอจ่ายจากบิลได้</p>
                    <a href={"/payments/new?sourceDocumentId=" + encodeURIComponent(selected.id)} onClick={event => {
                      if (dirty && !confirm("มีข้อมูลยังไม่บันทึก ต้องการออกหรือไม่?")) event.preventDefault();
                    }}>สร้างคำขอจ่ายจากบิลนี้</a>
                  </>}
                </section>
              )}
            {selected &&
              (me.catalogEnvironment === "production" ||
                me.mode === "mock") && (
                <section className="card">
                  <p aria-live="polite">
                    งานส่ง:{" "}
                    {(
                      {
                        queued: "กำลังส่ง · รอ worker",
                        running: "กำลังส่ง",
                        finished: "ตรวจผลจากสถานะเอกสาร",
                        blocked: "หยุดก่อนส่ง/ต้องตรวจประวัติ",
                        unknown: "รอตรวจสอบ · ห้ามส่งซ้ำ",
                      } as Record<string, string>
                    )[selected.submission_job?.status || ""] ||
                      "ยังไม่ได้ส่งเข้าคิว"}
                  </p>
                  <p>{me.role === "admin" ? "กดส่งได้โดยตรง ระบบจะส่งเบื้องหลังและแสดงผลในหน้ารายการ เอกสารใน FlowAccount จะอยู่ในสถานะรออนุมัติ" : "การแก้ร่างหลังอนุมัติจะต้องตรวจทานใหม่ เอกสารที่ส่งเข้า FlowAccount จะอยู่ในสถานะรออนุมัติ"}</p>
                  {me.role !== "admin" && <><label>
                    เหตุผลตรวจทาน
                    <textarea
                      value={reviewReason}
                      maxLength={1000}
                      onChange={(e) => setReviewReason(e.target.value)}
                    />
                  </label>
                  {[
                    {
                      action: "request-review",
                      text: "ขอตรวจทาน",
                      show:
                        selected.status === "draft" &&
                        ["editor", "admin"].includes(me.role),
                    },
                    {
                      action: "approve",
                      text: "อนุมัติพร้อมส่ง",
                      show:
                        selected.status === "pending_review" && me.canApprove,
                    },
                    {
                      action: "return",
                      text: "ตีกลับ",
                      show:
                        selected.status === "pending_review" &&
                        (me.canReview || me.canApprove),
                    },
                    {
                      action: "cancel-review",
                      text: "ยกเลิกคำขอตรวจทาน",
                      show:
                        selected.status === "pending_review" &&
                        selected.updated_by === me.id &&
                        ["editor", "admin"].includes(me.role),
                    },
                  ]
                    .filter((b) => b.show)
                    .map((b) => (
                      <button
                        key={b.action}
                        disabled={
                          busy ||
                          dirty ||
                          (["request-review", "approve"].includes(b.action) && paymentIncomplete) ||
                          (b.action === "return" && !reviewReason.trim())
                        }
                        onClick={() =>
                          run(async () => {
                            await open(
                              await api(
                                "receipts/" + selected.id + "/" + b.action,
                                "POST",
                                {
                                  version: selected.version,
                                  reason: reviewReason,
                                },
                              ),
                            );
                            setReviewReason("");
                          })
                        }
                      >
                        {b.text}
                      </button>
                    ))}
                  </>}
                  {selected.status === "approved" && (
                    <p className="error">
                      ปุ่มส่ง Production จะสร้างเอกสารจริงใน FlowAccount
                    </p>
                  )}
                </section>
              )}
            <footer className="bottom">
              {feedback}
              <div>
                <div className="total">
                  <small>
                    ยอดสุทธิ {dirty ? "· ยังไม่บันทึก" : "· บันทึกแล้ว"}
                  </small>
                  <b>{formatMoney(totals?.total || "—")} ฿</b>
                </div>
                <div className="actions">
                  {selected && (
                    <button
                      type="button"
                      disabled={dirty || busy}
                      className="print-button"
                      title={dirty ? "บันทึกร่างก่อนพิมพ์" : `พิมพ์กระดาษ ${printSettings?.paperWidth || "80"} มม.`}
                      aria-label={`พิมพ์กระดาษ ${printSettings?.paperWidth || "80"} มม.`}
                      onClick={() => void run(async () => { const config = await api("settings/receipts"); setPrintSettings(config.settings); await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); window.print(); })}
                    >
                      🖨 พิมพ์
                    </button>
                  )}
                  {selected && printSettings && <ReceiptExportActions receipt={selected} settings={printSettings} supplier={suppliers.find(s => s.id === selected.body.supplierId)} disabled={dirty || busy} />}
                  <button
                    disabled={busy || !editable}
                    onClick={() =>
                      run(async () => {
                        await save();
                      })
                    }
                  >
                    เก็บร่าง
                  </button>
                  {selected?.status === "synced" ? (
                    <div role="status" className="sent-document"><strong>{excludedFromReport(selected) ? receiptStatusLabel(selected) : "✓ ส่งเข้า FlowAccount แล้ว"}</strong><p>{selected.flow_number}</p><small>{excludedFromReport(selected) ? "ไม่นับยอดในรายงาน · เก็บประวัติไว้ · ส่งใบเดิมซ้ำไม่ได้" : "เอกสารใน FlowAccount อาจยังรออนุมัติ ไม่ต้องส่งซ้ำ"}</small></div>
                  ) : selected?.status === "submitting" || ["queued","running"].includes(selected?.submission_job?.status || "") ? (
                    <div><p role="status">ระบบกำลังส่งเบื้องหลัง ไม่ต้องส่งซ้ำ</p><button onClick={() => { returnToList(); void loadList(); }}>กลับหน้ารายการ</button></div>
                  ) : selected?.status === "unknown" ? (
                    <p role="status">รอตรวจสอบผลการส่ง ห้ามส่งซ้ำ</p>
                  ) : me.role === "admin" && me.catalogEnvironment === "production" ? (
                    <button className="primary" disabled={busy || paymentIncomplete || !me.submissionEnabled || !editable || (!!selected?.submission_job && !(selected.submission_job.status === "blocked" && selected.submission_job.draft_version !== selected.version))} onClick={() => run(sendDocument)}>
                      {busy ? "กำลังรับงานส่ง…" : "ส่งเข้า FlowAccount"}
                    </button>
                  ) : viewingReview && !me.submissionEnabled ? (
                    <div><button className="primary" disabled>ส่งเข้า FlowAccount</button><small>ยังปิดการส่งเอกสาร ต้องเปิดสิทธิ์ส่ง Production ก่อน</small></div>
                  ) : viewingReview ? (
                    <button
                      className="primary"
                      disabled={
                        busy || paymentIncomplete ||
                        (!!selected?.submission_job &&
                          !(
                            selected.submission_job.status === "blocked" &&
                            selected.submission_job.draft_version !==
                              selected.version
                          )) ||
                        dirty ||
                        !selected ||
                        !["sender", "admin"].includes(me.role) ||
                        (me.catalogEnvironment !== "production" &&
                          !["draft", "failed"].includes(selected.status)) ||
                        (me.catalogEnvironment === "production" &&
                          selected?.status !== "approved")
                      }
                      onClick={() => run(sendDocument)}
                    >
                      {busy
                        ? "กำลังส่ง…"
                        : "ส่งเข้า FlowAccount" + (me.mode === "mock" ? " (จำลอง)" : "")}
                    </button>
                  ) : (
                    <button
                      className="primary"
                      disabled={busy || (!selected && !editable)}
                      onClick={() =>
                        run(async () => {
                          if (dirty || !selected) await save();
                          setReview(true);
                        })
                      }
                    >
                      ตรวจทาน / ส่งเข้า FlowAccount →
                    </button>
                  )}
                </div>
              </div>
              {editable && draft.supplierId && paymentIncomplete && <div className="payment-send-warning" role="alert">
                <span>ยังส่งไม่ได้: {bankIssues.map(i => i.message).join("; ")}</span>
                <button type="button" disabled={busy} onClick={fixPaymentDetails}>แก้ไขข้อมูลสำหรับโอนเงิน</button>
              </div>}
            </footer>
          </>
        )}
        </>}
        {(tab === "report" || !editing) && feedback}
      </main>
    </>
  );
}
