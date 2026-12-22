import type { Metadata } from "next";
import RecoveryRequestForm from "@/components/RecoveryRequestForm";
export const metadata: Metadata = {
  title: "ลืมรหัสผ่าน • CK Recycle", robots: { index: false, follow: false }, referrer: "no-referrer",
};
export default function ForgotPassword() {
  return <main style={{ maxWidth: 460, margin: "60px auto", padding: 24 }}>
    <h1>ลืมรหัสผ่าน</h1>
    <p>กรอกชื่อผู้ใช้หรืออีเมลที่ลงทะเบียนไว้ เราจะส่งลิงก์ให้คุณตั้งรหัสผ่านใหม่</p>
    <RecoveryRequestForm />
    <p>หากบัญชียังไม่มีอีเมล หรือคุณเข้าอีเมลเดิมไม่ได้ กรุณาติดต่อผู้ดูแลระบบเพื่อยืนยันตัวตน</p>
    <p><a href="/login">กลับไปเข้าสู่ระบบ</a></p>
  </main>;
}
