"use client";

import { useEffect, useState } from "react";
import type { Receipt } from "@/lib/model";
import type { ReceiptPrintSettings } from "@/lib/receipt-print-settings";
import ReceiptPrint from "./ReceiptPrint";
import ReceiptExportActions from "./ReceiptExportActions";
import { paymentApi } from "./payments/PaymentApp";
import styles from "./receipt-viewer.module.css";

export default function ReceiptViewer({
  id,
  backHref,
}: {
  id: string;
  backHref: string;
}) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [settings, setSettings] = useState<ReceiptPrintSettings | null>(null);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setReceipt(null);
    setSettings(null);
    setError("");
    Promise.all([
      paymentApi<Receipt>("/api/receipts/" + encodeURIComponent(id), {
        signal: controller.signal,
      }),
      paymentApi<{ settings: ReceiptPrintSettings }>("/api/settings/receipts", {
        signal: controller.signal,
      }),
    ])
      .then(([data, config]) => {
        if (!controller.signal.aborted) {
          setReceipt(data);
          setSettings(config.settings);
        }
      })
      .catch((reason: Error) => {
        if (!controller.signal.aborted) setError(reason.message);
      });
    return () => controller.abort();
  }, [id, attempt]);

  async function printReceipt() {
    setPrinting(true);
    try {
      const config = await paymentApi<{ settings: ReceiptPrintSettings }>(
        "/api/settings/receipts",
      );
      setSettings(config.settings);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      window.print();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setPrinting(false);
    }
  }

  return (
    <main className={styles.viewer}>
      <div className={styles.toolbar}>
        <a href={backHref}>← กลับหน้ารายการจ่าย</a>
        <button
          type="button"
          disabled={!receipt || !settings || printing || Boolean(error)}
          onClick={() => void printReceipt()}
        >
          พิมพ์ใบรับสินค้า
        </button>
        {receipt && settings && !error && <ReceiptExportActions receipt={receipt} settings={settings} disabled={printing} />}
      </div>
      {error ? (
        <div className={styles.notice}>
          <p role="alert">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            ลองใหม่
          </button>
        </div>
      ) : receipt && settings ? (
        <div className={styles.paper}>
          <ReceiptPrint receipt={receipt} settings={settings} />
        </div>
      ) : (
        <p className={styles.notice} role="status">
          กำลังโหลดใบรับสินค้า…
        </p>
      )}
    </main>
  );
}
