import PaymentApp from "@/components/payments/PaymentApp";
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PaymentApp mode="detail" id={id} />;
}
