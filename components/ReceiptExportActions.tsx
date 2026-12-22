"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Receipt, Supplier } from "@/lib/model";
import type { ReceiptPrintSettings } from "@/lib/receipt-print-settings";
import {
  createReceiptImage,
  receiptImagePreviewUrl,
} from "@/lib/receipt-image";
import ReceiptPrint from "./ReceiptPrint";
import styles from "./receipt-export.module.css";

type PreparedImage = {
  file: File;
  url: string;
  previewUrl: string;
  key: string;
};
function canShareImage(file: File) {
  try {
    return (
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [file] })
    );
  } catch {
    return false;
  }
}
export default function ReceiptExportActions({
  receipt,
  settings,
  supplier,
  disabled = false,
}: {
  receipt: Receipt;
  settings: ReceiptPrintSettings;
  supplier?: Supplier;
  disabled?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  const [image, setImage] = useState<PreparedImage | null>(null);
  const [preparing, setPreparing] = useState(true);
  const [sharing, setSharing] = useState<"save" | "share" | null>(null);
  const [error, setError] = useState("");
  const [shareNote, setShareNote] = useState("");
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const capture = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const imageKey = JSON.stringify({ receipt, settings, supplier });
  const readyImage = image?.key === imageKey ? image : null;
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted || !capture.current) return;
    let active = true;
    setImage(null);
    setPreparing(true);
    setError("");
    setShareNote("");
    const node = capture.current;
    // Prepare before the click: native file sharing needs a fresh user gesture.
    createReceiptImage(node, receipt.body.reference, receipt.id)
      .then(async (file) => {
        const previewUrl = await receiptImagePreviewUrl(file);
        if (active)
          setImage({
            file,
            url: URL.createObjectURL(file),
            previewUrl,
            key: imageKey,
          });
      })
      .catch(() => {
        if (active) setError("สร้างรูปภาพไม่สำเร็จ กรุณาลองอีกครั้ง");
      })
      .finally(() => {
        if (active) setPreparing(false);
      });
    return () => {
      active = false;
    };
  }, [mounted, imageKey, attempt]);
  useEffect(
    () => () => {
      if (image) URL.revokeObjectURL(image.url);
    },
    [image],
  );
  useEffect(() => {
    if (!mounted || !dialog.current) return;
    if (open && !dialog.current.open) dialog.current.showModal();
    if (!open && dialog.current.open) dialog.current.close();
  }, [mounted, open]);

  function showPreview() {
    if (!open) opener.current = document.activeElement as HTMLElement;
    setOpen(true);
  }
  function saveImage() {
    if (disabled || preparing || sharing) return;
    if (
      navigator.maxTouchPoints > 0 ||
      window.matchMedia("(pointer: coarse)").matches
    ) {
      // Call immediately with the prepared file, preserving this tap's activation.
      void shareImage("save");
      return;
    }
    downloadImage();
  }
  function downloadImage() {
    if (disabled || preparing || sharing) return;
    if (!readyImage) {
      showPreview();
      return;
    }
    const link = document.createElement("a");
    link.href = readyImage.url;
    link.download = readyImage.file.name;
    document.body.append(link);
    link.click();
    link.remove();
  }
  async function shareImage(intent: "save" | "share" = "share") {
    if (disabled || preparing || sharing) return;
    if (!readyImage) {
      showPreview();
      return;
    }
    try {
      if (!canShareImage(readyImage.file)) {
        setShareNote(
          intent === "save"
            ? "เบราว์เซอร์นี้ไม่มีเมนูบันทึกรูปโดยตรง หากเปิดผ่าน LINE ให้เปิดหน้านี้ใน Safari หรือ Chrome แล้วกดบันทึกรูปภาพอีกครั้ง หรือเลือกดาวน์โหลดไฟล์ PNG ด้านล่าง"
            : "เบราว์เซอร์นี้เปิดเมนูแชร์ไฟล์ไม่ได้ ดาวน์โหลดไฟล์แล้วแนบส่งใน LINE ได้",
        );
        showPreview();
        return;
      }
      setSharing(intent);
      await navigator.share!({
        files: [readyImage.file],
        title: `${settings.documentTitle} ${receipt.body.reference}`.trim(),
      });
    } catch (reason) {
      if ((reason as { name?: string }).name !== "AbortError") {
        setShareNote(
          "เปิดเมนูบันทึก / แชร์ไม่ได้ กรุณาเปิดหน้านี้ใน Safari หรือ Chrome แล้วลองอีกครั้ง หรือเลือกดาวน์โหลดไฟล์ PNG ด้านล่าง",
        );
        showPreview();
      }
    } finally {
      setSharing(null);
    }
  }
  const locked =
    disabled || preparing || Boolean(sharing) || (!readyImage && !error);
  return (
    <>
      <span
        className={styles.buttons}
        role="group"
        aria-label="บันทึกและแชร์รูปบิล"
      >
        <button
          type="button"
          disabled={locked}
          title={
            disabled
              ? "บันทึกบิลก่อนส่งออกเป็นรูปภาพ"
              : "บันทึกหรือส่งต่อรูปบิล"
          }
          onClick={saveImage}
        >
          {preparing
            ? "กำลังเตรียมรูป…"
            : sharing === "save"
              ? "กำลังเปิดเมนู…"
              : "บันทึกรูปภาพ"}
        </button>
        <button
          type="button"
          disabled={locked}
          onClick={() => void shareImage()}
        >
          {sharing === "share" ? "กำลังแชร์…" : "แชร์ / LINE"}
        </button>
      </span>
      {mounted &&
        createPortal(
          <>
            <div className={styles.capture} aria-hidden="true">
              <div className={styles.frame} ref={capture}>
                <ReceiptPrint
                  receipt={receipt}
                  settings={settings}
                  supplier={supplier}
                  image
                />
              </div>
            </div>
            <dialog
              className={styles.dialog}
              ref={dialog}
              aria-label="รูปภาพใบรับสินค้า"
              onClose={() => {
                setOpen(false);
                opener.current?.focus();
              }}
            >
              <div className={styles.dialogHeading}>
                <strong>รูปภาพใบรับสินค้า</strong>
                <button type="button" onClick={() => setOpen(false)}>
                  ปิด
                </button>
              </div>
              {shareNote && <p role="status">{shareNote}</p>}
              {preparing ? (
                <p role="status">กำลังเตรียมรูปบิล…</p>
              ) : error ? (
                <div>
                  <p role="alert">{error}</p>
                  <button
                    type="button"
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    ลองสร้างรูปอีกครั้ง
                  </button>
                </div>
              ) : (
                readyImage && (
                  <>
                    <div className={styles.dialogActions}>
                      {canShareImage(readyImage.file) && (
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => void shareImage("save")}
                        >
                          {sharing ? "กำลังเปิดเมนู…" : "เปิดเมนูบันทึก / แชร์"}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={locked}
                        onClick={downloadImage}
                      >
                        ดาวน์โหลดไฟล์ PNG
                      </button>
                    </div>
                    <p className={styles.hint}>
                      ในเมนูของเครื่อง เลือกบันทึกรูปภาพหากมี หรือเลือก LINE
                      เพื่อส่งต่อ ส่วนการดาวน์โหลด PNG
                      จะบันทึกเป็นไฟล์และอาจเปิดหน้าดูไฟล์ของเครื่อง
                    </p>
                    <img
                      src={readyImage.previewUrl}
                      alt={`รูป${settings.documentTitle} ${receipt.body.reference}`}
                    />
                    <p className={styles.hint}>
                      หากเบราว์เซอร์ใน LINE ไม่มีเมนูบันทึกรูป ให้เปิดหน้านี้ใน
                      Safari หรือ Chrome แล้วลองอีกครั้ง
                    </p>
                  </>
                )
              )}
            </dialog>
          </>,
          document.body,
        )}
    </>
  );
}
