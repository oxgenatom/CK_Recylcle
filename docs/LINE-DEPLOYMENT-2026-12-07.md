# Deploy แท็บตั้งค่า LINE ขึ้นเว็บจริง

วันที่: 7 ธันวาคม 2569 (Asia/Bangkok)
สถานะ: **Deploy และ promote สำเร็จ**

## เว็บจริง

- URL: https://ck-recycle.vercel.app/account
- Deployment: `dpl_BeZBQPAThPLq2jQuz3HuRJZ5TCdN`
- URL deployment: https://ck-recycle-5fn0iiqf4-oxygenatoms-projects.vercel.app
- Source release commit: `53baa836ade359d42b11920b49f98f8c4ca8faf1`
- Release checkout: `D:/work/ck-live-release/source`

## ฐาน source และการรักษางานเดิม

ดึง source 140 files ผ่าน Vercel API จาก active deployment `dpl_14B5peoRZpWqdJRa8p6RUGPcfpF7` (fix draft-delete-position) แล้วรวม feature patch ผ่าน context checks ใช้ source live เป็นฐาน ไม่ deploy snapshot เก่าโดยตรง ตรวจ alias ก่อนสร้างและก่อน promote ยังเป็น deployment ฐานเดิม

ไฟล์ global CSS ของ production ไม่เปลี่ยน ตรวจไฟล์ CSS ที่เว็บให้บริการหลัง promote พบ receipt-list-entry, draft-delete และ white-space:nowrap เดิม ไม่มีการเปลี่ยนบัญชี/รหัสผ่าน/สิทธิ์หรือเปิดการส่ง FlowAccount เพิ่ม

## ฐานข้อมูลและ key

- ตรวจ production target host/database/company ที่ตั้งไว้และ TLS บน connection จริง
- สำรองข้อมูลเดิมแบบเข้ารหัสและตรวจถอดรหัสเทียบ snapshot ก่อน migration ไฟล์สำรองและ key เก็บใน ignored `.local` พร้อมจำกัด ACL ไม่อัปโหลดขึ้น source
- ใช้ transaction + advisory lock724001 + bounded lock/statement timeout ติดตั้งเฉพาะ011_payments,012_payment_sources,013_line_credentials และบันทึก ledger พร้อมกัน
- จำนวน receiving_documents/password_accounts/memberships ก่อนและหลังใน snapshot ไม่เปลี่ยน
- ตั้ง `LINE_SETTINGS_ENCRYPTION_KEY` แบบ sensitive บน Vercel production พร้อม APP_BASE_URL ของโดเมนจริง
- ตั้ง `PAYMENT_LINE_WORKER_ENABLED=false`; ยังไม่ตั้ง Token/Secret จริงและไม่ส่ง LINE

## ผลตรวจ

- Unit/service บน source ที่ rebase จากเว็บจริง: **66 ผ่าน / 0 ไม่ผ่าน** (source live ไม่มี test catalog-comparison เดิม จึงต่างจาก67ของ dev checkout)
- Typecheck และ production build: ผ่าน
- Staged deployment READY ก่อน promote; API `/api/settings/line` ตอบ401เมื่อไม่มี login
- หลัง promote aliasหลัก resolve ไป deployment ใหม่ READY
- HTTP account200 และตรวจ11 static assets จากโดเมนจริง: พบ tab LINE, Channel access token, Channel secret
- ตรวจไม่พบกุญแจเข้ารหัสใน HTML/JS public
- `/api/settings/line` และ `/api/payments` ตอบ401 พร้อม private,no-store เมื่อไม่ได้login; `/login` ตอบ200

## ข้อจำกัดการตรวจ

ไม่ได้กรอก/บันทึก Token จริง ไม่สร้าง/ยืนยันรายการจ่ายจริง ไม่ส่งข้อความ LINE เครื่องมือ CUA และ native Node UI runtime เปิด session เบราว์เซอร์ผู้ใช้ไม่ได้เพราะ Windows permission-path error จึงตรวจผ่าน HTTP/assets/DB และชุดทดสอบแทน ยังไม่ได้คลิกแท็บผ่าน session admin จริงหลัง promote ผู้ใช้สามารถเปิด URLบัญชีและเลือกตั้งค่า LINE ได้จาก browser เดิม ถ้ายังถือ JS เก่าให้ hard reload

## ขั้นต่อไปของเจ้าของระบบ

เปิด `/account` → ตั้งค่า LINE → กรอก Tokenใหม่จาก Reissue, Channel secret และ URLระบบ → บันทึก แล้วคัดลอก Webhookไป Verify ใน LINE Developers

การส่งข้อความยังปิดไว้ ต้องเตรียม LINE worker ที่ใช้ encryption keyเดียวกับเว็บและฐานข้อมูลบริษัท/scopeเดียวกัน รับ verified group event และเลือกกลุ่มให้ถูกก่อนเปิดส่ง ไม่กระทบ worker ส่งบัญชี FlowAccount เดิม

## Rollback

deploymentเดิมยังเก็บไว้ ใช้ Vercel promote กลับ `dpl_14B5peoRZpWqdJRa8p6RUGPcfpF7` หากจำเป็น แต่เก็บ additive schema/key/ข้อมูลจ่ายที่อาจเกิดใหม่ไว้ ไม่ drop tables หรือ restoreทับข้อมูลหลัง release โดยอัตโนมัติ
