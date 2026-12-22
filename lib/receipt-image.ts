export function receiptImageFilename(reference: string, id: string) {
  const name = (reference.trim() || `ใบรับสินค้า-${id.slice(0, 8)}`)
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return `${name || "ใบรับสินค้า"}.png`;
}

export function receiptImagePreviewUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("เปิดรูปภาพไม่สำเร็จ"));
    reader.readAsDataURL(file);
  });
}

export async function createReceiptImage(
  node: HTMLElement,
  reference: string,
  id: string,
): Promise<File> {
  await document.fonts.ready;
  const { toBlob } = await import("html-to-image");
  const { width, height } = node.getBoundingClientRect();
  if (!width || !height) throw new Error("ไม่พบเนื้อหาบิลสำหรับสร้างรูปภาพ");
  // Keep long bills within mobile canvas limits while retaining all their rows.
  const pixelRatio = Math.min(
    3,
    12000 / height,
    Math.sqrt(12000000 / (width * height)),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const blob = await Promise.race([
      toBlob(node, { backgroundColor: "#fff", pixelRatio, fontEmbedCSS: "" }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("สร้างรูปภาพไม่สำเร็จ กรุณาลองอีกครั้ง")),
          20000,
        );
      }),
    ]);
    if (!blob || !blob.size)
      throw new Error("สร้างรูปภาพไม่สำเร็จ กรุณาลองอีกครั้ง");
    return new File([blob], receiptImageFilename(reference, id), {
      type: "image/png",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
