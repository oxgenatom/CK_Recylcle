"use client";
import { useEffect, useState } from "react";
import type { DailyReport as Report } from "@/lib/daily-report";
import type { Receipt } from "@/lib/model";
import { formatMoney as money, formatQuantity } from "@/lib/format-money";
import { excludedFromReport, receiptStatusLabel, receiptStatusLabels } from "@/lib/receipt-status";

const labels = receiptStatusLabels;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export default function DailyReport({ onOpen }: { onOpen: (receipt: Receipt) => void }) {
  const [date, setDate] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(false);
  const [checkMessage, setCheckMessage] = useState("");
  async function checkFlowStatuses() {
    if (!report || checking) return;
    const candidates = report.receipts.filter(r => r.status === "synced" && r.flow_id);
    setChecking(true);
    let completed = 0, failed = 0;
    let reason = "";
    try {
      for (const [index, receipt] of candidates.entries()) {
        setCheckMessage(`กำลังตรวจสอบ FlowAccount ${index + 1}/${candidates.length}`);
        try {
          const response = await fetch(`/api/receipts/${receipt.id}/refresh-status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: receipt.version }) });
          if (!response.ok) {
            const data = await response.json();
            reason = data.error || "ตรวจบางใบไม่สำเร็จ";
            failed++;
            if ([401, 403, 429].includes(response.status)) { failed += candidates.length - index - 1; break; }
          } else completed++;
        } catch { failed++; reason = "เชื่อมต่อไม่สำเร็จ ใบที่ตรวจไม่สำเร็จยังคงสถานะและยอดเดิม"; }
      }
      setCheckMessage(`ตรวจสอบสำเร็จ ${completed} ใบ${failed ? ` · ยังไม่สำเร็จ ${failed} ใบ: ${reason}` : ""}`);
      setRevision(v => v + 1);
    } finally { setChecking(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setReport(null);
    fetch("/api/reports/daily?date=" + encodeURIComponent(date), { cache: "no-store", signal: controller.signal })
      .then(async (res) => { const data = await res.json(); if (!res.ok) throw new Error(data.error || "โหลดรายงานไม่สำเร็จ"); return data as Report; })
      .then(setReport)
      .catch((e) => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [date, revision]);
  return <section className="daily-report" aria-label="รายงานรายวัน">
    <div className="card">
      <h2>สรุปใบรับสินค้ารายวัน · {date}</h2>
      <p className="note">อ้างอิงวันที่บนเอกสาร เฉพาะข้อมูลในระบบและสภาพแวดล้อมปัจจุบัน ยอดรวมไม่รวมใบที่ยืนยันยกเลิกหรือลบใน FlowAccount กดตรวจสอบสถานะเพื่ออัปเดตก่อนสรุปจบวัน</p>
      <div className="fields">
        <label>วันที่เอกสาร<input type="date" required disabled={checking} value={date} onChange={(e) => { if (e.target.value) { setDate(e.target.value); setCheckMessage(""); } }} /></label>
        <div className="actions"><button disabled={loading || checking || !report} onClick={() => window.print()}>พิมพ์รายงานจบวัน</button><button disabled={loading || checking} onClick={() => setRevision((v) => v + 1)}>รีเฟรชรายงาน</button><button disabled={loading || checking || !report?.receipts.some(r => r.status === "synced" && r.flow_id)} onClick={checkFlowStatuses}>ตรวจสอบสถานะจาก FlowAccount</button></div>
      </div>
      {checkMessage && <p role="status">{checkMessage}</p>}
    </div>
    {loading && <p role="status">กำลังโหลดรายงาน…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {report && <>
      <div className="report-metrics">
        {[ ["ใบรับสินค้าทั้งหมด", `${report.count} ใบ`], ["ผู้จำหน่ายที่นับยอด", `${report.suppliers} ราย`], ["ยอดรวมที่นับในรายงาน", `${money(report.total)} ฿`], ["ยอดสร้างเอกสารแล้วที่นับในรายงาน", `${money(report.syncedTotal)} ฿`] ].map(([label, value]) => <div className="card" key={label}><small>{label}</small><h2>{value}</h2></div>)}
      </div>
      {!!report.excludedCount && <p className="card">ไม่นับยอดเอกสารยกเลิก/ลบ {report.excludedCount} ใบ ทั้งยอดเงินและจำนวนสินค้า · ยังคงแสดงประวัติด้านล่าง</p>}
      {!report.count ? <p className="card">ไม่มีใบรับสินค้าในวันที่เลือก</p> : <>
        <div className="card"><h2>แยกตามสถานะ</h2><div className="report-table"><table><thead><tr><th>สถานะ</th><th>จำนวนใบ</th><th>ยอดรวม (บาท)</th></tr></thead><tbody>{report.statuses.map((s) => <tr key={s.status}><td>{labels[s.status] || s.status}</td><td>{s.count}</td><td>{money(s.total)}</td></tr>)}</tbody></table></div></div>
        <div className="card"><h2>สรุปสินค้าที่นับในรายงาน</h2><p className="note">ไม่รวมใบยกเลิก/ลบ แยกหน่วยสินค้า ยอดรายการก่อนส่วนลดท้ายบิล และก่อนปรับ VAT ตามรูปแบบเอกสาร</p><div className="report-table"><table><thead><tr><th>สินค้า</th><th>จำนวน</th><th>หน่วย</th><th>ยอดรายการ (บาท)</th></tr></thead><tbody>{report.products.map((p, i) => <tr key={i}><td>{p.name}</td><td>{formatQuantity(p.quantity)}</td><td>{p.unit}</td><td>{money(p.amount)}</td></tr>)}</tbody></table></div></div>
        <div className="card"><h2>ใบรับสินค้า · {report.date}</h2><div className="report-table"><table><thead><tr><th>เลขเอกสาร</th><th>ผู้จำหน่าย</th><th>สถานะ</th><th>ยอดที่นับ (บาท)</th></tr></thead><tbody>{report.receipts.map((r) => <tr key={r.id}><td><button disabled={checking} onClick={() => onOpen(r)}>{r.flow_number || r.body.reference || "เปิดใบรับสินค้า"}</button></td><td>{r.body.supplier.name}</td><td>{receiptStatusLabel(r)}{excludedFromReport(r) && <small> · ไม่นับยอด (เดิม {money(r.totals.total)} บาท)</small>}{r.flow_checked_at && <small> · ตรวจล่าสุด {new Date(r.flow_checked_at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })}</small>}</td><td>{money(excludedFromReport(r) ? "0" : r.totals.total)}</td></tr>)}</tbody></table></div></div>
      </>}
    </>}
  </section>;
}
