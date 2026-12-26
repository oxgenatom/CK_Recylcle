"use client";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import ReceiptPrint from "./ReceiptPrint";
import {
  defaultReceiptPrintSettings,
  type ReceiptPrintConfiguration,
  type ReceiptPrintSettings,
} from "@/lib/receipt-print-settings";
import {
  receiptReference,
  receiptReferencePrefixSchema,
} from "@/lib/reference";
import type { Receipt } from "@/lib/model";
import type { CompanyHeaderImport } from "@/lib/flowaccount/company-info";
import styles from "./receipt-settings.module.css";

type Configuration = ReceiptPrintConfiguration & { canEdit: boolean };
async function requestSettings(
  value?: ReceiptPrintConfiguration,
): Promise<Configuration> {
  const response = await fetch("/api/settings/receipts", {
    method: value ? "PUT" : "GET",
    headers: value ? { "Content-Type": "application/json" } : undefined,
    body: value ? JSON.stringify(value) : undefined,
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error || "โหลดการตั้งค่าบิลไม่สำเร็จ");
  return result;
}

function sampleReceipt(settings: ReceiptPrintSettings): Receipt {
  const prefix = receiptReferencePrefixSchema.safeParse(
    settings.referencePrefix,
  );
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return {
    id: "receipt-preview",
    version: 1,
    status: "synced",
    mode: "mock",
    flow_id: null,
    flow_number: null,
    updated_at: "",
    created_by: "",
    updated_by: "",
    body: {
      supplierId: "preview",
      supplier: {
        id: "preview",
        name: "ลูกค้าตัวอย่าง",
        address: "99 ถนนตัวอย่าง เขตตัวอย่าง กรุงเทพฯ",
        taxId: "",
        branch: "",
        branchCode: "",
        group: 3,
        zip: "",
      },
      buyer: "พนักงานตัวอย่าง",
      customerPhone: "081-234-5678",
      date,
      reference: receiptReference(date, 1, prefix.success ? prefix.data : "CK"),
      notes: "",
      warehouse: "",
      po: "",
      vatMode: "none",
      discount: "0",
      bank: {
        name: "ธนาคารตัวอย่าง",
        accountName: "ลูกค้าตัวอย่าง",
        accountNumber: "0000000000",
        branch: "",
      },
      items: [
        {
          productId: "1",
          quantity: "10",
          price: "4",
          product: {
            id: "1",
            masterId: "1",
            unitId: "1",
            name: "กระดาษ",
            code: "",
            unit: "กก.",
            price: "4",
            type: 5,
            vatType: 3,
          },
        },
        {
          productId: "2",
          quantity: "12",
          price: "2",
          product: {
            id: "2",
            masterId: "2",
            unitId: "1",
            name: "ขวดแก้ว",
            code: "",
            unit: "กก.",
            price: "2",
            type: 5,
            vatType: 3,
          },
        },
        {
          productId: "3",
          quantity: "15",
          price: "2",
          product: {
            id: "3",
            masterId: "3",
            unitId: "1",
            name: "พลาสติก",
            code: "",
            unit: "กก.",
            price: "2",
            type: 5,
            vatType: 3,
          },
        },
      ],
    },
    totals: {
      subtotal: "94",
      discount: "0",
      taxable: "94",
      vat: "0",
      total: "94",
      lines: ["40", "24", "30"],
    },
  };
}

export default function ReceiptSettings() {
  const loadSequence = useRef(0);
  const [configuration, setConfiguration] = useState<Configuration | null>(
    null,
  );
  const [settings, setSettings] = useState<ReceiptPrintSettings>({
    ...defaultReceiptPrintSettings,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [importingCompany, setImportingCompany] = useState(false);
  const [companyImport, setCompanyImport] =
    useState<CompanyHeaderImport | null>(null);
  const [companyError, setCompanyError] = useState("");
  const dirty =
    !!configuration &&
    JSON.stringify(settings) !== JSON.stringify(configuration.settings);
  async function load() {
    const requestId = ++loadSequence.current;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const next = await requestSettings();
      if (requestId !== loadSequence.current) return;
      setConfiguration(next);
      setSettings(next.settings);
    } catch (error) {
      if (requestId === loadSequence.current)
        setError((error as Error).message);
    } finally {
      if (requestId === loadSequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      loadSequence.current += 1;
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const stop = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);
  function change<K extends keyof ReceiptPrintSettings>(
    key: K,
    value: ReceiptPrintSettings[K],
  ) {
    setSettings((previous) => ({ ...previous, [key]: value }));
    setMessage("");
  }
  async function importCompany() {
    if (!configuration?.canEdit || busy || importingCompany) return;
    setImportingCompany(true);
    setCompanyError("");
    setCompanyImport(null);
    try {
      const response = await fetch("/api/settings/receipts/company", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "ดึงข้อมูลบริษัทไม่สำเร็จ");
      setCompanyImport(result);
    } catch (error) {
      setCompanyError((error as Error).message);
    } finally {
      setImportingCompany(false);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!configuration?.canEdit || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const next = await requestSettings({
        settings,
        version: configuration.version,
      });
      setConfiguration(next);
      setSettings(next.settings);
      setMessage("บันทึกการตั้งค่าบิลแล้ว");
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className={styles.root}>
      <div className={styles.topbar}>
        <a href="/">← กลับหน้ารับสินค้า</a>
        <a href="/account">ตั้งค่าบัญชี</a>
      </div>
      <div className={styles.heading}>
        <div>
          <span className={styles.eyebrow}>ME RECYCLE / ตั้งค่าเอกสาร</span>
          <h1>ออกแบบบิลของคุณ</h1>
          <p>ปรับหัวบิล ท้ายบิล และรูปแบบกระดาษ พร้อมดูตัวอย่างทันที</p>
        </div>
        <span className={styles.badge}>ใบรับสินค้า</span>
      </div>
      {error && (
        <div className={styles.error} role="alert">
          {error}{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                !dirty ||
                confirm("โหลดค่าล่าสุดและละทิ้งการแก้ไขที่ยังไม่บันทึกหรือไม่?")
              )
                void load();
            }}
          >
            โหลดค่าล่าสุด
          </button>
        </div>
      )}
      {message && (
        <p className={styles.success} role="status">
          {message}
        </p>
      )}
      {!configuration ? (
        <p role="status">
          {busy ? "กำลังโหลดการตั้งค่าบิล…" : "ยังโหลดการตั้งค่าบิลไม่ได้"}
        </p>
      ) : (
        <>
          {!configuration.canEdit && (
            <p className={styles.notice}>
              ดูรูปแบบบิลได้ ผู้ดูแลระบบเป็นผู้แก้ไขการตั้งค่าของบริษัท
            </p>
          )}
          <div className={styles.layout}>
            <form onSubmit={save} className={styles.form}>
              <fieldset
                disabled={busy || importingCompany || !configuration.canEdit}
              >
                <section className={styles.card}>
                  <div className={styles.sectionHeading}>
                    <span>01</span>
                    <div>
                      <h2>หัวบิล</h2>
                      <p>ข้อมูลบริษัทที่ลูกค้าจะเห็นบนเอกสาร</p>
                    </div>
                  </div>
                  {configuration.canEdit && (
                    <div className={styles.companyImport}>
                      <button
                        type="button"
                        disabled={busy || importingCompany}
                        onClick={() => void importCompany()}
                      >
                        {importingCompany
                          ? "กำลังดึงข้อมูลบริษัท…"
                          : "ดึงข้อมูลบริษัทจาก FlowAccount"}
                      </button>
                      <p className={styles.hint}>
                        ตรวจข้อมูลบริษัทที่เชื่อมต่อก่อนนำมาใช้
                        แล้วแก้ไขหัวบิลต่อได้
                      </p>
                      {companyError && (
                        <p className={styles.importError} role="alert">
                          {companyError}
                        </p>
                      )}
                      {companyImport && (
                        <div
                          className={styles.companyResult}
                          aria-label="ข้อมูลบริษัทที่ดึงมา"
                        >
                          <small>
                            {companyImport.source === "mock"
                              ? "ข้อมูลจำลองสำหรับทดสอบ"
                              : "ข้อมูลจาก FlowAccount"}{" "}
                            ·{" "}
                            {new Date(companyImport.fetchedAt).toLocaleString(
                              "th-TH",
                              { timeZone: "Asia/Bangkok" },
                            )}
                          </small>
                          <strong>{companyImport.companyName}</strong>
                          {companyImport.headerText ? (
                            <p>{companyImport.headerText}</p>
                          ) : (
                            <p>ไม่มีข้อมูลที่อยู่หรือช่องทางติดต่อ</p>
                          )}
                          <div>
                            <button
                              type="button"
                              onClick={() => {
                                setSettings((previous) => ({
                                  ...previous,
                                  companyName: companyImport.companyName,
                                  headerText: companyImport.headerText,
                                }));
                                setCompanyImport(null);
                                setMessage(
                                  "นำข้อมูลบริษัทมาใส่หัวบิลแล้ว กรุณาตรวจสอบและบันทึกการตั้งค่า",
                                );
                              }}
                            >
                              ใช้ข้อมูลนี้กับหัวบิล
                            </button>
                            <button
                              type="button"
                              onClick={() => setCompanyImport(null)}
                            >
                              ปิดข้อมูลที่ดึงมา
                            </button>
                          </div>
                          <p className={styles.hint}>
                            แทนที่เฉพาะชื่อบริษัทและข้อความเพิ่มเติมบนหัวบิล
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  <label>
                    ชื่อบริษัท / ชื่อร้าน
                    <input
                      required
                      maxLength={150}
                      value={settings.companyName}
                      onChange={(e) => change("companyName", e.target.value)}
                    />
                  </label>
                  <label>
                    ชื่อเอกสาร
                    <input
                      required
                      maxLength={80}
                      value={settings.documentTitle}
                      onChange={(e) => change("documentTitle", e.target.value)}
                    />
                  </label>
                  <label>
                    ข้อความเพิ่มเติมบนหัวบิล
                    <textarea
                      rows={3}
                      maxLength={1000}
                      placeholder="ที่อยู่ เบอร์โทร เลขประจำตัวผู้เสียภาษี"
                      value={settings.headerText}
                      onChange={(e) => change("headerText", e.target.value)}
                    />
                  </label>
                </section>
                <section className={styles.card}>
                  <div className={styles.sectionHeading}>
                    <span>02</span>
                    <div>
                      <h2>เลขเอกสารและหัวข้ออ้างอิง</h2>
                      <p>กำหนดคำนำหน้าเลขเอกสารและชื่อหัวข้อของบริษัท</p>
                    </div>
                  </div>
                  <label>
                    ข้อความหัวข้ออ้างอิง
                    <input
                      required
                      maxLength={50}
                      value={settings.referenceLabel}
                      onChange={(e) => change("referenceLabel", e.target.value)}
                    />
                  </label>
                  <label>
                    คำนำหน้าเลขเอกสาร
                    <input
                      required
                      maxLength={20}
                      pattern="[A-Za-z0-9ก-๙]+(?:(?:-|_)[A-Za-z0-9ก-๙]+)*"
                      title="ใช้ตัวอักษรไทย อังกฤษ ตัวเลข ขีดกลางหรือขีดล่าง โดยเริ่มและจบด้วยตัวอักษรหรือตัวเลข"
                      placeholder="เช่น CK หรือ ME"
                      spellCheck={false}
                      aria-describedby="reference-prefix-hint"
                      value={settings.referencePrefix}
                      onChange={(e) =>
                        change("referencePrefix", e.target.value)
                      }
                    />
                  </label>
                  <p id="reference-prefix-hint" className={styles.hint}>
                    เช่น ME-20261222-01 ·
                    ใช้กับบิลที่สร้างใหม่หลังบันทึกเท่านั้น เลขบิลเดิมคงเดิม
                    และลำดับประจำวันรันต่อโดยไม่เริ่มใหม่
                  </p>
                  <p className={styles.hint}>
                    ใช้ตัวอักษรไทย อังกฤษ ตัวเลข ขีดกลางหรือขีดล่าง ไม่เกิน 20
                    ตัว ไม่ต้องใส่ขีดท้าย ระบบเติมวันที่และลำดับให้อัตโนมัติ
                  </p>
                </section>
                <section className={styles.card}>
                  <div className={styles.sectionHeading}>
                    <span>03</span>
                    <div>
                      <h2>ท้ายบิล</h2>
                      <p>ฝากข้อความถึงลูกค้าได้หลายบรรทัด</p>
                    </div>
                  </div>
                  <label>
                    ข้อความท้ายบิล
                    <textarea
                      rows={3}
                      maxLength={1000}
                      placeholder="ขอบคุณที่ใช้บริการ / เงื่อนไขหรือช่องทางติดต่อ"
                      value={settings.footerText}
                      onChange={(e) => change("footerText", e.target.value)}
                    />
                  </label>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={settings.showBank}
                      onChange={(e) => change("showBank", e.target.checked)}
                    />
                    แสดงบัญชีธนาคารลูกค้า
                  </label>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={settings.showSignature}
                      onChange={(e) =>
                        change("showSignature", e.target.checked)
                      }
                    />
                    แสดงช่องลงชื่อผู้รับสินค้า
                  </label>
                  <p className={styles.hint}>
                    เอกสารพิมพ์จาก Me Recycle · ไม่ใช่ใบกำกับภาษี
                  </p>
                </section>
                <section className={styles.card}>
                  <div className={styles.sectionHeading}>
                    <span>04</span>
                    <div>
                      <h2>ข้อมูลบนบิล วันที่ กระดาษ และตัวอักษร</h2>
                    </div>
                  </div>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={settings.showSupplierAddress}
                      onChange={(e) =>
                        change("showSupplierAddress", e.target.checked)
                      }
                    />
                    แสดงที่อยู่ผู้จำหน่ายบนบิล
                  </label>
                  <p className={styles.hint}>
                    ปิดเพื่อซ่อนที่อยู่ในตัวอย่างบิล งานพิมพ์ และรูปบิล
                    ข้อมูลที่อยู่ในระบบและที่ส่งไป FlowAccount ยังคงเดิม
                  </p>
                  <label>
                    รูปแบบวันที่
                    <select
                      aria-label="รูปแบบวันที่"
                      value={settings.dateFormat}
                      onChange={(e) =>
                        change(
                          "dateFormat",
                          e.target.value as ReceiptPrintSettings["dateFormat"],
                        )
                      }
                    >
                      <option value="iso">2026-12-11 (ค.ศ.)</option>
                      <option value="thai-long">11 ธันวาคม 2569 (พ.ศ.)</option>
                    </select>
                  </label>
                  <p className={styles.hint}>
                    เลือกรูปแบบวันที่บนบิลพิมพ์และรูปภาพ พร้อมดูตัวอย่างทันที
                  </p>
                  <div className={styles.fields}>
                    <label>
                      ขนาดกระดาษ
                      <select
                        aria-label="ขนาดกระดาษ"
                        value={settings.paperWidth}
                        onChange={(e) =>
                          change("paperWidth", e.target.value as "58" | "80")
                        }
                      >
                        <option value="80">80 มม.</option>
                        <option value="58">58 มม.</option>
                      </select>
                    </label>
                    <label>
                      ขนาดตัวอักษร
                      <select
                        aria-label="ขนาดตัวอักษร"
                        value={settings.fontSize}
                        onChange={(e) =>
                          change(
                            "fontSize",
                            e.target.value as ReceiptPrintSettings["fontSize"],
                          )
                        }
                      >
                        <option value="small">เล็ก</option>
                        <option value="normal">มาตรฐาน</option>
                        <option value="large">ใหญ่</option>
                      </select>
                    </label>
                  </div>
                  <p className={styles.hint}>
                    เลือกขนาดกระดาษในหน้าต่างเครื่องพิมพ์ให้ตรงกัน
                    และปิดหัว–ท้ายกระดาษของเบราว์เซอร์
                  </p>
                </section>
              </fieldset>
              {configuration.canEdit && (
                <div className={styles.actions}>
                  <span>
                    {dirty
                      ? "มีการแก้ไขที่ยังไม่บันทึก"
                      : "ใช้รูปแบบนี้กับบิลของบริษัท"}
                  </span>
                  <button
                    type="submit"
                    className="primary"
                    disabled={busy || importingCompany || !dirty}
                  >
                    {busy ? "กำลังบันทึก…" : "บันทึกการตั้งค่า"}
                  </button>
                </div>
              )}
              <p className={styles.hint}>
                หัวบิล ท้ายบิล รูปแบบวันที่
                และกระดาษใช้เมื่อพิมพ์บิลทั้งใหม่และเดิม
                คำนำหน้าเลขเอกสารใช้เฉพาะบิลใหม่
                เลขเอกสารและยอดเงินของบิลเดิมคงเดิม
              </p>
            </form>
            <aside className={styles.preview} aria-label="ตัวอย่างรูปแบบบิล">
              <div className={styles.previewHeading}>
                <div>
                  <h2>ตัวอย่างบิล</h2>
                  <p>ข้อมูลตัวอย่าง · {settings.paperWidth} มม.</p>
                </div>
                <button type="button" onClick={() => window.print()}>
                  พิมพ์ตัวอย่าง
                </button>
              </div>
              <div className={styles.paper}>
                <ReceiptPrint
                  receipt={sampleReceipt(settings)}
                  settings={settings}
                  preview
                />
              </div>
            </aside>
          </div>
        </>
      )}
    </main>
  );
}
