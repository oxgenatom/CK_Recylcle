"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import styles from "./payments.module.css";
import { safeReturnPath } from "@/lib/safe-return-path";
import BillItemsEditor from "./BillItemsEditor";

export type Payment = {
  id: string;
  paymentNo: string;
  status: string;
  version: number;
  recipientName: string;
  bankName: string;
  accountNumber: string;
  amount: string;
  description: string;
  createdBy: string;
  createdAt: string;
  paidAt?: string | null;
  confirmedAt?: string | null;
  paidBy?: string | null;
  notificationStatus?: string;
  reason?: string;
  sourceDocumentId?: string | null;
  sourceVersion?: number | null;
  sourceReference?: string | null;
};
type Attachment = {
  uploadedBy?: string;
  id: string;
  name: string;
  type: string;
  contentType?: string;
  size?: number;
  uploadedAt?: string;
};
type PaymentEvent = {
  id?: string | number;
  action: string;
  actor?: string;
  createdAt?: string;
  reason?: string;
  detail?: { reason?: string };
};
type Capabilities = {
  canEdit: boolean;
  canSubmit: boolean;
  canReturn: boolean;
  canCancel: boolean;
  canConfirmPaid: boolean;
};
type Detail = {
  billItemsSync?: {
    state: string;
    updatedAt: string;
    oldTotal: string;
    newTotal: string;
    reason: string;
  } | null;
  flowBillBankSync?: {
    state: string;
    code: string | null;
    updatedAt: string;
    syncedAt: string | null;
  } | null;
  flowSlipSync?: {
    state: string;
    code: string | null;
    filename: string;
    flowNumber: string;
    uploadedAt: string | null;
  } | null;
  payment: Payment;
  attachments: Attachment[];
  events: PaymentEvent[];
  capabilities: Capabilities;
};
type Actor = { id: string; role: string };
type PaymentFields = {
  recipientName: string;
  bankName: string;
  accountNumber: string;
  amount: string;
  description: string;
};
type Mode = "mine" | "queue" | "history" | "new" | "detail";

const statusLabels: Record<string, string> = {
  draft: "ฉบับร่าง",
  pending: "รอโอน",
  returned: "ส่งกลับแก้ไข",
  paid: "โอนแล้ว",
  cancelled: "ยกเลิก",
};
const eventLabels: Record<string, string> = {
  "bill-items-staged": "บันทึกร่างแก้รายการสินค้า",
  "bill-items-synced": "แก้บิลเดิมใน FlowAccount และปรับยอดคำขอจ่ายแล้ว",
  "bill-items-discarded": "ยกเลิกร่างแก้รายการสินค้า",
  "flow-bank-note-synced": "อัปเดตข้อมูลบัญชีในหมายเหตุบิล FlowAccount แล้ว",
  submit: "ส่งคำขอจ่าย",
  return: "ส่งกลับแก้ไข",
  cancel: "ยกเลิก",
  "confirm-paid": "ยืนยันโอนแล้ว",
  "attachment-uploaded": "แนบเอกสาร",
  created: "สร้างรายการ",
  updated: "แก้ไขข้อมูล",
  submitted: "ส่งคำขอจ่าย",
  returned: "ส่งกลับแก้ไข",
  cancelled: "ยกเลิก",
  paid: "ยืนยันโอนแล้ว",
  confirmed_paid: "ยืนยันโอนแล้ว",
  attachment_uploaded: "แนบเอกสาร",
};
const blankFields: PaymentFields = {
  recipientName: "",
  bankName: "",
  accountNumber: "",
  amount: "",
  description: "",
};
const emptyCapabilities: Capabilities = {
  canEdit: false,
  canSubmit: false,
  canReturn: false,
  canCancel: false,
  canConfirmPaid: false,
};

function currentReturnPath() {
  return safeReturnPath(window.location.pathname + window.location.search);
}
class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function paymentApi<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(path, { ...options, cache: "no-store" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401)
      window.location.assign(
        "/login?returnTo=" + encodeURIComponent(currentReturnPath()),
      );
    if (
      response.status === 403 &&
      String(body.error || "").includes("เปลี่ยนรหัสผ่าน")
    )
      window.location.assign(
        "/account?returnTo=" + encodeURIComponent(currentReturnPath()),
      );
    throw new ApiError(
      body.error || "ไม่สามารถดำเนินการได้ กรุณาลองใหม่",
      response.status,
    );
  }
  return body as T;
}
function jsonRequest(method: string, body: unknown, key?: string): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body: JSON.stringify(body),
  };
}
function money(value: string) {
  const n = Number(value);
  return Number.isFinite(n)
    ? n.toLocaleString("th-TH", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    : value;
}
function datetime(value?: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.valueOf())
    ? "—"
    : d.toLocaleString("th-TH", {
        timeZone: "Asia/Bangkok",
        dateStyle: "medium",
        timeStyle: "short",
      });
}
function localNow() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date())
    .replace(" ", "T");
}
function toFields(p: Payment): PaymentFields {
  return {
    recipientName: p.recipientName,
    bankName: p.bankName,
    accountNumber: p.accountNumber,
    amount: p.amount,
    description: p.description,
  };
}

export function PaymentShell({
  children,
  role,
  mode,
}: {
  children: ReactNode;
  role?: string;
  mode?: Mode | "settings";
}) {
  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">
          CK <span>RECYCLE</span>
        </a>
        <div>
          <b>รายการจ่ายเงิน</b>
          <small>บันทึกคำขอและหลักฐานการโอน</small>
        </div>
        <span className={styles.role}>
          {role === "admin"
            ? "ผู้ดูแลระบบ"
            : role
              ? "พนักงาน"
              : "กำลังตรวจสิทธิ์"}
        </span>
      </header>
      <div className={styles.layout}>
        <nav className={styles.nav} aria-label="เมนูรายการจ่าย">
          <a
            href="/payments/mine"
            aria-current={mode === "mine" ? "page" : undefined}
          >
            รายการของฉัน
          </a>
          <a
            href="/payments/new"
            aria-current={mode === "new" ? "page" : undefined}
          >
            สร้างรายการจ่าย
          </a>
          {role === "admin" && (
            <>
              <a
                href="/payments"
                aria-current={mode === "queue" ? "page" : undefined}
              >
                รายการรอโอน
              </a>
              <a
                href="/payments/history"
                aria-current={mode === "history" ? "page" : undefined}
              >
                ประวัติการจ่าย
              </a>
              <a
                href="/settings/line"
                aria-current={mode === "settings" ? "page" : undefined}
              >
                ตั้งค่า LINE
              </a>
            </>
          )}
          <a href="/">กลับหน้ารับสินค้า</a>
          <a href="/account">บัญชีและพนักงาน</a>
        </nav>
        <main className={styles.main}>{children}</main>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`${styles.badge} ${status === "paid" ? styles.paid : status === "pending" ? styles.pending : ""}`}
    >
      {status === "paid" ? "✓ " : ""}
      {statusLabels[status] || status}
    </span>
  );
}

export default function PaymentApp({ mode, id }: { mode: Mode; id?: string }) {
  const [actor, setActor] = useState<Actor | null>(null),
    [actorReady, setActorReady] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    paymentApi<Actor>("/api/me")
      .then((a) => {
        if (active) {
          setActor(a);
          setActorReady(true);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  const adminOnly = mode === "queue" || mode === "history";
  return (
    <PaymentShell role={actor?.role} mode={mode}>
      <div className={styles.pageTitle}>
        <div>
          <small>CK Recycle / การจ่ายเงิน</small>
          <h1>
            {mode === "mine"
              ? "รายการของฉัน"
              : mode === "queue"
                ? "รายการรอโอน"
                : mode === "history"
                  ? "ประวัติการจ่าย"
                  : mode === "new"
                    ? "สร้างรายการจ่ายเงิน"
                    : "รายละเอียดรายการจ่าย"}
          </h1>
        </div>
        {(mode === "mine" || mode === "queue") && (
          <a className={styles.primaryLink} href="/payments/new">
            สร้างรายการ
          </a>
        )}
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className={styles.success} role="status">
          {message}
        </p>
      )}
      {!actorReady ? (
        <p role="status">กำลังตรวจสอบบัญชีผู้ใช้…</p>
      ) : adminOnly && actor?.role !== "admin" ? (
        <p className={styles.error} role="alert">
          หน้านี้สำหรับแอดมินเท่านั้น{" "}
          <a href="/payments/mine">กลับรายการของฉัน</a>
        </p>
      ) : mode === "new" ? (
        <CreatePayment onError={setError} />
      ) : mode === "detail" && id ? (
        <PaymentDetail
          id={id}
          actorId={actor?.id}
          onError={setError}
          onMessage={setMessage}
        />
      ) : (
        <PaymentList
          mode={mode as "mine" | "queue" | "history"}
          onError={setError}
        />
      )}
    </PaymentShell>
  );
}

function PaymentList({
  mode,
  onError,
}: {
  mode: "mine" | "queue" | "history";
  onError: (s: string) => void;
}) {
  const [items, setItems] = useState<Payment[]>([]),
    [loading, setLoading] = useState(true),
    [query, setQuery] = useState("");
  const [status, setStatus] = useState(() => {
    const fromUrl =
      typeof window === "undefined"
        ? ""
        : new URLSearchParams(window.location.search).get("status") || "";
    return (
      fromUrl ||
      (mode === "queue" ? "pending" : mode === "history" ? "paid" : "")
    );
  });
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState<string | null>(null),
    [nextCursor, setNextCursor] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    onError("");
    try {
      const params = new URLSearchParams({
        scope: mode === "mine" ? "mine" : "company",
        status,
        q: search,
      });
      if (cursor) params.set("cursor", cursor);
      const d = await paymentApi<{
        items: Payment[];
        nextCursor?: string | null;
      }>("/api/payments?" + params);
      setItems(d.items);
      setNextCursor(d.nextCursor || null);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [mode, status, search, cursor, onError]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <>
      <form
        className={styles.filters}
        onSubmit={(e) => {
          e.preventDefault();
          setCursor(null);
          setSearch(query);
        }}
      >
        <label>
          ค้นหาเลขที่หรือชื่อผู้รับ
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={100}
            placeholder="เลขที่รายการ / ผู้รับเงิน"
          />
        </label>
        <label>
          สถานะ
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setCursor(null);
            }}
          >
            <option value="">ทุกสถานะ</option>
            {Object.entries(statusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={loading}>
          ค้นหา
        </button>
        <button type="button" disabled={loading} onClick={() => void load()}>
          อัปเดต
        </button>
      </form>
      {loading ? (
        <p role="status">กำลังโหลดรายการ…</p>
      ) : items.length === 0 ? (
        <div className={styles.empty}>
          <h2>ยังไม่มีรายการในเงื่อนไขนี้</h2>
          <p>
            {mode === "mine"
              ? "สร้างรายการจ่ายเพื่อส่งให้แอดมินตรวจสอบ"
              : "รายการที่ตรงเงื่อนไขจะแสดงที่นี่"}
          </p>
        </div>
      ) : (
        <div className={styles.list}>
          {items.map((p) => (
            <a
              href={"/payments/" + encodeURIComponent(p.id)}
              className={styles.listRow}
              key={p.id}
            >
              <div>
                <b>{p.paymentNo}</b>
                <span>{p.recipientName}</span>
                <small>
                  {p.bankName} • บัญชีลงท้าย {p.accountNumber.slice(-4)}
                </small>
              </div>
              <div className={styles.rowEnd}>
                <strong>{money(p.amount)} บาท</strong>
                <StatusBadge status={p.status} />
                <small>{datetime(p.createdAt)}</small>
              </div>
            </a>
          ))}
        </div>
      )}
      <div className={styles.actions}>
        {cursor && (
          <button onClick={() => setCursor(null)} disabled={loading}>
            กลับหน้าแรก
          </button>
        )}
        {nextCursor && (
          <button onClick={() => setCursor(nextCursor)} disabled={loading}>
            หน้าถัดไป
          </button>
        )}
      </div>
    </>
  );
}

function FieldInputs({
  fields,
  setFields,
  disabled,
  linked,
  allowBankDetailsEdit,
}: {
  fields: PaymentFields;
  setFields: (p: PaymentFields) => void;
  disabled?: boolean;
  linked?: boolean;
  allowBankDetailsEdit?: boolean;
}) {
  const update = (key: keyof PaymentFields, value: string) =>
    setFields({ ...fields, [key]: value });
  return (
    <div className={styles.fields}>
      <label>
        ชื่อผู้รับ / ชื่อบัญชี <em>*</em>
        <input
          required
          maxLength={200}
          value={fields.recipientName}
          disabled={disabled || (linked && !allowBankDetailsEdit)}
          onChange={(e) => update("recipientName", e.target.value)}
          autoComplete="off"
        />
      </label>
      <label>
        ธนาคาร <em>*</em>
        <input
          required
          maxLength={100}
          value={fields.bankName}
          disabled={disabled || (linked && !allowBankDetailsEdit)}
          onChange={(e) => update("bankName", e.target.value)}
          placeholder="เช่น กสิกรไทย"
        />
      </label>
      <label>
        เลขบัญชี <em>*</em>
        <input
          required
          inputMode="numeric"
          pattern="[0-9]{6,20}"
          maxLength={20}
          value={fields.accountNumber}
          disabled={disabled || (linked && !allowBankDetailsEdit)}
          onChange={(e) => update("accountNumber", e.target.value)}
          autoComplete="off"
        />
        <small>ตัวเลข 6–20 หลัก รวมเลขศูนย์ด้านหน้า</small>
      </label>
      <label>
        ยอดโอน (บาท) <em>*</em>
        <input
          required
          inputMode="decimal"
          pattern="[0-9]+(\.[0-9]{1,2})?"
          maxLength={16}
          value={fields.amount}
          disabled={disabled || linked}
          onChange={(e) => update("amount", e.target.value)}
          placeholder="0.00"
        />
        <small>ระบุยอดมากกว่า 0 ทศนิยมไม่เกิน 2 ตำแหน่ง</small>
      </label>
      <label className={styles.full}>
        รายละเอียดการจ่าย <em>*</em>
        <textarea
          required
          rows={3}
          maxLength={2000}
          value={fields.description}
          disabled={disabled}
          onChange={(e) => update("description", e.target.value)}
        />
      </label>
    </div>
  );
}

function CreatePayment({ onError }: { onError: (s: string) => void }) {
  const [fields, setFields] = useState<PaymentFields>(blankFields),
    [busy, setBusy] = useState(false),
    [dirty, setDirty] = useState(false);
  const [source, setSource] = useState<{
      sourceDocumentId: string;
      sourceReference: string;
    } | null>(null),
    [sourceLoading, setSourceLoading] = useState(true),
    [sourceFailed, setSourceFailed] = useState(false);
  useEffect(() => {
    const sourceDocumentId = new URLSearchParams(window.location.search).get(
      "sourceDocumentId",
    );
    if (!sourceDocumentId) {
      setSourceLoading(false);
      return;
    }
    paymentApi<
      PaymentFields & { sourceDocumentId: string; sourceReference: string }
    >("/api/payments/source/" + encodeURIComponent(sourceDocumentId))
      .then((d) => {
        setFields({
          recipientName: d.recipientName,
          bankName: d.bankName,
          accountNumber: d.accountNumber,
          amount: d.amount,
          description: d.description,
        });
        setSource(d);
      })
      .catch((e) => {
        onError(e.message);
        setSourceFailed(true);
      })
      .finally(() => setSourceLoading(false));
  }, [onError]);
  const key = useRef<string | null>(null),
    lastPayload = useRef("");
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function create(e: FormEvent) {
    e.preventDefault();
    if (sourceLoading || sourceFailed) return;
    setBusy(true);
    onError("");
    const body = {
      ...fields,
      ...(source ? { sourceDocumentId: source.sourceDocumentId } : {}),
    };
    const payload = JSON.stringify(body);
    if (!key.current || payload !== lastPayload.current) {
      key.current = crypto.randomUUID();
      lastPayload.current = payload;
    }
    try {
      const d = await paymentApi<{ payment: Payment }>(
        "/api/payments",
        jsonRequest("POST", body, key.current),
      );
      setDirty(false);
      window.location.assign("/payments/" + encodeURIComponent(d.payment.id));
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  }
  if (sourceLoading) return <p role="status">กำลังตรวจสอบบิลต้นทาง…</p>;
  if (sourceFailed)
    return (
      <p>
        ไม่สามารถใช้บิลต้นทางนี้สร้างคำขอจ่ายได้
        กรุณาตรวจสถานะและข้อมูลบัญชีในบิลก่อน <a href="/">กลับหน้ารับสินค้า</a>
      </p>
    );
  return (
    <form className={styles.panel} onSubmit={create}>
      <h2>ข้อมูลผู้รับและยอดเงิน</h2>
      {source && (
        <p className={styles.linkedSource}>
          บิลต้นทาง: <b>{source.sourceReference}</b> • ชื่อ บัญชี
          และยอดเงินอ้างอิงจากบิลที่สร้างแล้ว
        </p>
      )}
      <p>บันทึกร่างก่อน แล้วแนบเอกสารและส่งคำขอจากหน้ารายละเอียด</p>
      <FieldInputs
        fields={fields}
        setFields={(p) => {
          setFields(p);
          setDirty(true);
        }}
        disabled={busy}
        linked={Boolean(source)}
      />
      <div className={styles.actions}>
        <button className={styles.primary} disabled={busy}>
          {busy ? "กำลังบันทึก…" : "บันทึกฉบับร่าง"}
        </button>
      </div>
    </form>
  );
}

function PaymentDetail({
  id,
  actorId,
  onError,
  onMessage,
}: {
  id: string;
  actorId?: string;
  onError: (s: string) => void;
  onMessage: (s: string) => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState(false),
    [editingBill, setEditingBill] = useState(false),
    [fields, setFields] = useState<PaymentFields>(blankFields);
  const [confirming, setConfirming] = useState(false),
    [action, setAction] = useState<"return" | "cancel" | null>(null),
    [reason, setReason] = useState("");
  const [paidAt, setPaidAt] = useState(localNow),
    [acknowledged, setAcknowledged] = useState(false),
    [selectedSlip, setSelectedSlip] = useState("");
  const requestKeys = useRef<Record<string, { payload: string; key: string }>>(
    {},
  );
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (editing || editingBill) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editing, editingBill]);
  const route = "/api/payments/" + encodeURIComponent(id);
  const load = useCallback(async () => {
    const d = await paymentApi<Detail>(route);
    d.attachments ||= [];
    d.events ||= [];
    d.capabilities = { ...emptyCapabilities, ...d.capabilities };
    setDetail(d);
    setFields(toFields(d.payment));
    return d;
  }, [route]);
  useEffect(() => {
    let active = true;
    load()
      .then((d) => {
        if (
          active &&
          new URLSearchParams(window.location.search).get("action") ===
            "confirm" &&
          d.capabilities.canConfirmPaid
        )
          setConfirming(true);
      })
      .catch((e) => onError(e.message));
    return () => {
      active = false;
    };
  }, [load, onError]);
  useEffect(() => {
    if (
      !["preparing", "sending"].includes(
        detail?.flowBillBankSync?.state || "",
      ) &&
      !["preparing", "sending"].includes(detail?.billItemsSync?.state || "") &&
      (!detail?.flowSlipSync ||
        !["queued", "retry", "preparing", "sending"].includes(
          detail.flowSlipSync.state,
        ))
    )
      return;
    const timer = setInterval(() => {
      void load().catch((e) => onError(e.message));
    }, 5000);
    return () => clearInterval(timer);
  }, [
    detail?.flowSlipSync?.state,
    detail?.flowBillBankSync?.state,
    detail?.billItemsSync?.state,
    load,
    onError,
  ]);
  function requestKey(name: string, body: unknown) {
    const payload = JSON.stringify(body),
      previous = requestKeys.current[name];
    if (!previous || previous.payload !== payload)
      requestKeys.current[name] = { payload, key: crypto.randomUUID() };
    return requestKeys.current[name].key;
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    onError("");
    onMessage("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConfirming(false);
        setAcknowledged(false);
        setEditing(false);
        try {
          await load();
        } catch {
          /* Keep original conflict visible. */
        }
        onError("รายการเปลี่ยนแล้ว กรุณาตรวจข้อมูลล่าสุดก่อนดำเนินการอีกครั้ง");
      } else {
        if (e instanceof ApiError && e.status === 502) {
          try {
            await load();
          } catch {
            /* Keep the original error visible. */
          }
        }
        onError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }
  async function transition(name: string, extra: Record<string, unknown> = {}) {
    if (!detail) return;
    const body = { version: detail.payment.version, ...extra };
    await paymentApi(
      route + "/" + name,
      jsonRequest(
        "POST",
        body,
        ["submit", "confirm-paid"].includes(name)
          ? requestKey(name, body)
          : undefined,
      ),
    );
    await load();
    setAction(null);
    setReason("");
    setConfirming(false);
    setAcknowledged(false);
    onMessage(
      name === "confirm-paid"
        ? "บันทึกการโอนแล้ว เปิดดูบิลและสลิปได้จากประวัติการจ่าย"
        : "บันทึกเรียบร้อยแล้ว",
    );
  }
  async function upload(file: File, type: "supporting" | "slip") {
    if (file.size > 4 * 1024 * 1024)
      throw new Error("ไฟล์ต้องมีขนาดไม่เกิน 4 MB");
    if (!["image/jpeg", "image/png", "application/pdf"].includes(file.type))
      throw new Error("รองรับเฉพาะ JPEG, PNG และ PDF");
    const data = new FormData();
    data.set("file", file);
    data.set("type", type);
    const result = await paymentApi<{ attachment: Attachment }>(
      route + "/attachments",
      { method: "POST", body: data },
    );
    await load();
    if (type === "slip") setSelectedSlip(result.attachment.id);
    onMessage("แนบไฟล์เรียบร้อยแล้ว");
  }
  if (!detail) return <p role="status">กำลังโหลดรายละเอียด…</p>;
  const { payment: p, capabilities: c, attachments, events } = detail;
  const slips = attachments.filter(
    (f) => f.type === "slip" && (!actorId || f.uploadedBy === actorId),
  );
  return (
    <>
      <div className={styles.detailHeader}>
        <div>
          <small>เลขที่รายการ</small>
          <h2>{p.paymentNo}</h2>
          <small>สร้างเมื่อ {datetime(p.createdAt)}</small>
        </div>
        <StatusBadge status={p.status} />
      </div>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}>
          <h2>รายละเอียดการจ่าย</h2>
          {c.canEdit && !editing && !editingBill && (
            <button
              disabled={busy}
              onClick={() => {
                setEditing(true);
                setFields(toFields(p));
              }}
            >
              แก้ไขข้อมูล
            </button>
          )}
        </div>
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await paymentApi(
                  route,
                  jsonRequest("PATCH", { version: p.version, ...fields }),
                );
                await load();
                setEditing(false);
                onMessage("บันทึกข้อมูลแล้ว");
              });
            }}
          >
            {p.sourceDocumentId && p.status === "returned" && (
              <p>
                แก้ไขชื่อบัญชี ธนาคาร และเลขบัญชีสำหรับรายการจ่ายนี้ได้
                เมื่อส่งคำขอใหม่จะอัปเดตข้อมูลบัญชีในหมายเหตุของบิล FlowAccount
                นี้
              </p>
            )}
            <FieldInputs
              fields={fields}
              setFields={setFields}
              disabled={busy}
              linked={Boolean(p.sourceDocumentId)}
              allowBankDetailsEdit={p.status === "returned"}
            />
            <div className={styles.actions}>
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                ยกเลิกการแก้ไข
              </button>
              <button className={styles.primary} disabled={busy}>
                บันทึกข้อมูล
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className={styles.amount}>
              {money(p.amount)} <span>บาท</span>
            </div>
            <dl className={styles.summary}>
              <dt>ชื่อผู้รับ / ชื่อบัญชี</dt>
              <dd>{p.recipientName}</dd>
              <dt>ธนาคาร</dt>
              <dd>{p.bankName}</dd>
              <dt>เลขบัญชี</dt>
              <dd className={styles.account}>{p.accountNumber}</dd>
              <dt>รายละเอียด</dt>
              <dd>{p.description}</dd>
              {p.sourceDocumentId && (
                <>
                  <dt>บิลต้นทาง</dt>
                  <dd>
                    <a
                      href={
                        "/receipts/" +
                        encodeURIComponent(p.sourceDocumentId) +
                        "/view?payment=" +
                        encodeURIComponent(p.id)
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      เปิดบิล {p.sourceReference || "ต้นทาง"}{" "}
                      เพื่อตรวจสอบรายการสินค้า
                    </a>
                    <small className={styles.sourceHint}>เปิดในแท็บใหม่</small>
                  </dd>
                </>
              )}
              {p.reason && (
                <>
                  <dt>เหตุผลล่าสุด</dt>
                  <dd>{p.reason}</dd>
                </>
              )}
              {p.status === "paid" && (
                <>
                  <dt>เวลาโอน</dt>
                  <dd>{datetime(p.paidAt)}</dd>
                  <dt>เวลาบันทึกยืนยัน</dt>
                  <dd>{datetime(p.confirmedAt)}</dd>
                </>
              )}
            </dl>
          </>
        )}
      </section>
      {p.sourceDocumentId &&
        (p.status === "returned" || detail.flowBillBankSync) && (
          <section
            className={styles.panel}
            aria-label="ข้อมูลบัญชีในบิล FlowAccount"
          >
            <h2>ข้อมูลบัญชีในบิล FlowAccount</h2>
            <p>
              อัปเดตเฉพาะหมายเหตุของบิลนี้ เมื่อส่งคำขอใหม่
              โดยบิลต้องอยู่สถานะรออนุมัติ
            </p>
            {detail.flowBillBankSync && (
              <p role="status">
                {(
                  {
                    preparing: "กำลังตรวจสอบบิล FlowAccount",
                    sending: "กำลังอัปเดตข้อมูลบัญชีในหมายเหตุบิล",
                    synced: "อัปเดตหมายเหตุบิล FlowAccount สำเร็จแล้ว",
                    failed:
                      "ยังอัปเดตไม่สำเร็จ กรุณาตรวจบิลแล้วส่งคำขออีกครั้ง",
                    uncertain:
                      "ยังยืนยันผลไม่ได้ กดส่งคำขอจ่ายอีกครั้งเพื่อตรวจสอบบิลก่อนแก้ข้อมูลต่อ",
                  } as Record<string, string>
                )[detail.flowBillBankSync.state] || "รอส่งคำขอใหม่"}
              </p>
            )}
          </section>
        )}
      {p.status === "paid" && p.sourceDocumentId && (
        <section
          className={styles.panel}
          aria-label="สถานะส่งสลิปไป FlowAccount"
        >
          <h2>สลิปใน FlowAccount</h2>
          <p role="status">
            {detail.flowSlipSync
              ? (
                  {
                    queued: "รอส่งสลิปที่ยืนยันแล้วไปแนบใน FlowAccount",
                    retry: "รอเชื่อมต่อ FlowAccount เพื่อส่งสลิปอีกครั้ง",
                    preparing: "กำลังตรวจบิลต้นทางก่อนส่งสลิป",
                    sending: "กำลังส่งสลิปเข้า FlowAccount",
                    uploaded: "แนบสลิปใน FlowAccount สำเร็จแล้ว",
                    blocked:
                      "ยังส่งสลิปไม่ได้ กรุณาตรวจบิลต้นทางและไฟล์ที่ยืนยัน",
                    failed:
                      "ส่งสลิปไม่สำเร็จ กรุณาตรวจใน FlowAccount หรือติดต่อแอดมิน",
                    uncertain:
                      "ยังยืนยันผลส่งไม่ได้ กรุณาตรวจไฟล์ใน FlowAccount ก่อนแนบซ้ำ",
                  } as Record<string, string>
                )[detail.flowSlipSync.state] || detail.flowSlipSync.state
              : "รายการนี้ยังไม่มีคิวส่งสลิปอัตโนมัติ ใช้กับรายการที่ยืนยันโอนหลังเปิดระบบนี้"}
          </p>
          {detail.flowSlipSync?.flowNumber && (
            <p>เอกสาร: {detail.flowSlipSync.flowNumber}</p>
          )}
          {detail.flowSlipSync?.uploadedAt && (
            <p>ส่งสำเร็จเมื่อ {datetime(detail.flowSlipSync.uploadedAt)}</p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await load();
              })
            }
          >
            รีเฟรชสถานะสลิป
          </button>
        </section>
      )}
      {p.sourceDocumentId && p.status === "returned" && !editing && (
        <BillItemsEditor
          key={p.version}
          id={id}
          version={p.version}
          syncStamp={detail.billItemsSync?.updatedAt}
          busy={busy}
          request={paymentApi}
          run={run}
          onSaved={async (message) => {
            await load();
            onMessage(message);
          }}
          onEditing={setEditingBill}
        />
      )}
      <section className={styles.panel}>
        <h2>เอกสารประกอบและสลิป</h2>
        {attachments.length === 0 ? (
          <p>ยังไม่มีเอกสารแนบ</p>
        ) : (
          <ul className={styles.fileList}>
            {attachments.map((f) => (
              <li key={f.id}>
                <a
                  href={route + "/attachments/" + encodeURIComponent(f.id)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {f.name}
                </a>
                <small>
                  {f.type === "slip" ? "สลิปการโอน" : "เอกสารประกอบ"}
                  {f.size ? " • " + Math.ceil(f.size / 1024) + " KB" : ""}
                </small>
              </li>
            ))}
          </ul>
        )}
        {c.canEdit && !editing && !editingBill && (
          <label className={styles.upload}>
            แนบเอกสารประกอบ (JPEG / PNG / PDF ไม่เกิน 4 MB)
            <input
              type="file"
              accept="image/jpeg,image/png,application/pdf"
              disabled={busy}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void run(() => upload(file, "supporting"));
              }}
            />
          </label>
        )}
      </section>
      {!editing && !editingBill && (
        <div className={styles.actions}>
          {c.canCancel && (
            <button
              disabled={busy}
              onClick={() => {
                setAction("cancel");
                setReason("");
                setConfirming(false);
              }}
            >
              ยกเลิกรายการ
            </button>
          )}
          {c.canReturn && (
            <button
              disabled={busy}
              onClick={() => {
                setAction("return");
                setReason("");
                setConfirming(false);
              }}
            >
              ส่งกลับแก้ไข
            </button>
          )}
          {c.canSubmit && (
            <button
              className={styles.primary}
              disabled={busy}
              onClick={() => void run(() => transition("submit"))}
            >
              {busy
                ? "กำลังดำเนินการ…"
                : detail.billItemsSync &&
                    detail.billItemsSync.state !== "synced"
                  ? "ส่งแก้บิลเดิมและส่งคำขอจ่าย"
                  : "ส่งคำขอจ่าย"}
            </button>
          )}
          {c.canConfirmPaid && (
            <button
              className={styles.primary}
              disabled={busy}
              onClick={() => {
                setConfirming(true);
                setAction(null);
                setAcknowledged(false);
              }}
            >
              แจ้งโอนแล้ว
            </button>
          )}
        </div>
      )}
      {action && (
        <form
          className={styles.panel}
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => transition(action, { reason }));
          }}
        >
          <h2>
            {action === "return"
              ? "ส่งกลับให้พนักงานแก้ไข"
              : "ยืนยันการยกเลิกรายการ"}
          </h2>
          <label>
            เหตุผล <em>*</em>
            <textarea
              required
              minLength={1}
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={busy}
            />
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() => setAction(null)}
            >
              ย้อนกลับ
            </button>
            <button
              disabled={busy || !reason.trim()}
              className={styles.primary}
            >
              ยืนยัน{action === "return" ? "ส่งกลับ" : "ยกเลิก"}
            </button>
          </div>
        </form>
      )}
      {confirming && c.canConfirmPaid && (
        <form
          className={styles.panel}
          onSubmit={(e) => {
            e.preventDefault();
            if (!selectedSlip) {
              onError("กรุณาแนบและเลือกสลิปก่อนยืนยัน");
              return;
            }
            void run(() =>
              transition("confirm-paid", {
                slipAttachmentId: selectedSlip,
                paidAt: new Date(paidAt + ":00+07:00").toISOString(),
                acknowledged,
              }),
            );
          }}
        >
          <h2>ยืนยันว่าโอนเงินแล้ว</h2>
          <p>
            ตรวจสอบชื่อผู้รับ บัญชี และยอด {money(p.amount)} บาท
            ให้ตรงกับการโอนผ่านธนาคาร
          </p>
          <div className={styles.fields}>
            <label>
              วันเวลาโอน (ประเทศไทย) <em>*</em>
              <input
                type="datetime-local"
                required
                value={paidAt}
                disabled={busy}
                onChange={(e) => setPaidAt(e.target.value)}
              />
            </label>
            <label>
              แนบสลิปการโอน <em>*</em>
              <input
                type="file"
                accept="image/jpeg,image/png,application/pdf"
                disabled={busy}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void run(() => upload(file, "slip"));
                }}
              />
              <small>JPEG / PNG / PDF ไม่เกิน 4 MB</small>
            </label>
            {slips.length > 0 && (
              <label className={styles.full}>
                เลือกสลิปที่จะใช้ยืนยัน <em>*</em>
                <select
                  required
                  value={selectedSlip}
                  disabled={busy}
                  onChange={(e) => setSelectedSlip(e.target.value)}
                >
                  <option value="">เลือกสลิป</option>
                  {slips.map((f) => (
                    <option value={f.id} key={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              required
              checked={acknowledged}
              disabled={busy}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            ฉันตรวจสอบชื่อ บัญชี ยอดเงิน และโอนผ่านธนาคารเรียบร้อยแล้ว
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              ย้อนกลับ
            </button>
            <button
              className={styles.primary}
              disabled={busy || !selectedSlip || !acknowledged}
            >
              {busy ? "กำลังบันทึก…" : "ยืนยันโอนแล้ว"}
            </button>
          </div>
        </form>
      )}
      <section className={styles.panel}>
        <h2>ประวัติการดำเนินการ</h2>
        {events.length ? (
          <ol className={styles.timeline}>
            {events.map((event, index) => (
              <li key={event.id || index}>
                <b>{eventLabels[event.action] || event.action}</b>
                <small>
                  {datetime(event.createdAt)}
                  {event.actor ? " • " + event.actor : ""}
                </small>
                {(event.reason || event.detail?.reason) && (
                  <p>{event.reason || event.detail?.reason}</p>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p>ยังไม่มีประวัติการดำเนินการ</p>
        )}
      </section>
    </>
  );
}
