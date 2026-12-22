import type { Metadata } from "next";
import RecoveryResetForm from "@/components/RecoveryResetForm";
export const metadata: Metadata = {
  title: "ตั้งรหัสผ่านใหม่ • CK Recycle", robots: { index: false, follow: false }, referrer: "no-referrer",
};
export default function ResetPassword() {
  return <main style={{ maxWidth: 460, margin: "60px auto", padding: 24 }}>
    <h1>ตั้งรหัสผ่านใหม่</h1>
    <RecoveryResetForm />
  </main>;
}
