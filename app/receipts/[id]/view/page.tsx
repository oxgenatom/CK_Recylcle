import ReceiptViewer from "@/components/ReceiptViewer";

export const metadata = { title: "ใบรับสินค้า | CK Recycle" };

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ payment?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const backHref = typeof query.payment === "string"
    ? "/payments/" + encodeURIComponent(query.payment)
    : "/payments/mine";
  return <ReceiptViewer id={id} backHref={backHref} />;
}
