"use client";
import { useEffect, useState } from "react";
import { calculate } from "@/lib/money";
import type { BillCorrectionView } from "@/lib/payments/bill-correction-model";
import styles from "./payments.module.css";

type Item = { productId: string; quantity: string; price: string };
type Props = {
  id: string;
  version: number;
  syncStamp?: string;
  busy: boolean;
  request: <T>(path: string, options?: RequestInit) => Promise<T>;
  run: (action: () => Promise<void>) => Promise<void>;
  onSaved: (message: string) => Promise<unknown>;
  onEditing: (editing: boolean) => void;
};
const labels: Record<string, string> = {
  pending: "เตรียมแก้บิลแล้ว · ยังไม่ส่งไป FlowAccount",
  preparing: "กำลังตรวจสอบบิล FlowAccount",
  sending: "กำลังส่งแก้บิลเดิมใน FlowAccount",
  uncertain: "ยังยืนยันผลไม่ได้ · กดส่งคำขออีกครั้งเพื่อตรวจสอบบิลเดิม",
  failed: "ยังแก้บิลไม่สำเร็จ · กรุณาตรวจสถานะบิลแล้วส่งใหม่",
  synced: "แก้บิลเดิมและปรับยอดคำขอจ่ายสำเร็จแล้ว",
};
const money = (value: string) =>
  Number(value).toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export default function BillItemsEditor({
  id,
  version,
  syncStamp,
  busy,
  request,
  run,
  onSaved,
  onEditing,
}: Props) {
  const [data, setData] = useState<BillCorrectionView | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [reason, setReason] = useState("");
  const route = "/api/payments/" + encodeURIComponent(id) + "/bill-items";
  useEffect(() => () => onEditing(false), [onEditing]);
  useEffect(() => {
    let active = true;
    request<BillCorrectionView | null>(route)
      .then((value) => {
        if (active) {
          setData(value);
          setError("");
        }
      })
      .catch(() => {
        if (active) setError("โหลดรายการสินค้าไม่สำเร็จ กรุณารีเฟรชหน้า");
      });
    return () => {
      active = false;
    };
  }, [route, version, syncStamp, request]);
  if (error)
    return (
      <section className={styles.panel}>
        <h2>รายการสินค้าในบิล</h2>
        <p role="status">{error}</p>
      </section>
    );
  if (!data) return null;
  const pending = data.state !== "none" && data.state !== "synced";
  const change = (index: number, patch: Partial<Item>) =>
    setItems(
      items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  const close = () => {
    setEditing(false);
    onEditing(false);
  };
  let total = "";
  try {
    total = calculate({
      items,
      vatMode: data.vatMode,
      discount: data.discount,
    }).total;
  } catch {
    /* Invalid input is reported by the form/server. */
  }
  const body = (value: unknown, method = "POST"): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  return (
    <section className={styles.panel} aria-label="แก้รายการสินค้าในบิลเดิม">
      <div className={styles.sectionHeading}>
        <h2>รายการสินค้าในบิล</h2>
        {data.canEdit && !editing && (
          <button
            disabled={busy}
            onClick={() => {
              setItems(
                data.items.map(({ productId, quantity, price }) => ({
                  productId,
                  quantity,
                  price,
                })),
              );
              setReason(pending ? data.reason : "");
              setEditing(true);
              onEditing(true);
            }}
          >
            แก้รายการสินค้า จำนวน และราคา
          </button>
        )}
      </div>
      <p>
        บิล {data.reference} · FlowAccount {data.flowNumber}
      </p>
      {labels[data.state] && <p role="status">{labels[data.state]}</p>}
      <p>
        ยอดบิลปัจจุบัน {money(data.originalTotals.total)} บาท
        {pending ? ` → ยอดหลังแก้ ${money(data.totals.total)} บาท` : ""}
      </p>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await request(
                route,
                body({
                  version,
                  sourceVersion: data.sourceVersion,
                  items,
                  reason,
                }),
              );
              close();
              await onSaved("บันทึกร่างแก้บิลแล้ว กรุณาตรวจยอดแล้วส่งคำขอจ่าย");
            });
          }}
        >
          <fieldset disabled={busy} className={styles.billItemsFieldset}>
            {items.map((item, index) => (
              <div key={index} className={styles.billItem}>
                <label>
                  สินค้า {index + 1}
                  <select
                    required
                    aria-label={`สินค้า ${index + 1}`}
                    value={item.productId}
                    onChange={(e) => {
                      const product = data.products.find(
                        (p) => p.id === e.target.value,
                      );
                      change(index, {
                        productId: e.target.value,
                        price: product?.price || "0",
                      });
                    }}
                  >
                    {data.products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name} ({product.unit})
                        {product.code ? ` · ${product.code}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <div className={styles.fields}>
                  <label>
                    จำนวน
                    <input
                      required
                      inputMode="decimal"
                      type="number"
                      min="0.0001"
                      max="999999999.9999"
                      step="0.0001"
                      aria-label={`จำนวน ${index + 1}`}
                      value={item.quantity}
                      onChange={(e) =>
                        change(index, { quantity: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    ราคา/หน่วย
                    <input
                      required
                      inputMode="decimal"
                      type="number"
                      min="0"
                      max="999999999.9999"
                      step="0.0001"
                      aria-label={`ราคา ${index + 1}`}
                      value={item.price}
                      onChange={(e) => change(index, { price: e.target.value })}
                    />
                  </label>
                </div>
                <button
                  type="button"
                  disabled={items.length <= 1}
                  onClick={() => setItems(items.filter((_, i) => i !== index))}
                >
                  ลบรายการ {index + 1}
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={items.length >= 100 || !data.products.length}
              onClick={() => {
                const product = data.products[0];
                setItems([
                  ...items,
                  {
                    productId: product.id,
                    quantity: "1",
                    price: product.price,
                  },
                ]);
              }}
            >
              เพิ่มรายการสินค้า
            </button>
            <label>
              เหตุผลที่แก้บิล
              <textarea
                required
                maxLength={1000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <p>
              ยอดหลังแก้ {total ? money(total) : "—"} บาท ·
              ใช้ภาษีและส่วนลดเดิมของบิล
            </p>
            <p>
              บันทึกร่างก่อน แล้วกดส่งแก้บิลเดิมและส่งคำขอจ่าย
              ระบบจะปรับยอดเมื่อยืนยันผลจาก FlowAccount แล้ว
            </p>
            <div className={styles.actions}>
              <button type="button" onClick={close}>
                ปิดการแก้สินค้า
              </button>
              <button className={styles.primary}>บันทึกร่างแก้บิล</button>
            </div>
          </fieldset>
        </form>
      ) : (
        <>
          <ol>
            {data.items.map((item, i) => (
              <li key={i}>
                {item.product.name} · {item.quantity} {item.product.unit} ×{" "}
                {Number(item.price).toLocaleString("th-TH", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4,
                })}
              </li>
            ))}
          </ol>
          {pending && <p>เหตุผล: {data.reason}</p>}
          {pending && data.canEdit && (
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await request(route, body({ version }, "DELETE"));
                  await onSaved("ยกเลิกร่างแก้บิลแล้ว");
                })
              }
            >
              ยกเลิกร่างแก้บิล
            </button>
          )}
          {data.canEdit && (
            <p>
              แก้ได้เมื่อคำขอจ่ายถูกส่งกลับ และบิล FlowAccount
              ยังอยู่สถานะรออนุมัติ
            </p>
          )}
        </>
      )}
    </section>
  );
}
