# ส่งมอบโมดูลรายการจ่ายเงินและ LINE

อัปเดต 7 ธันวาคม 2569: แอดมินกรอก Token/Secret/URL ผ่าน `/account` → ตั้งค่า LINE ได้แล้ว ใช้ encrypted DB credentials ร่วมกันระหว่างเว็บ/Worker หลังตั้ง keyเซิร์ฟเวอร์ครั้งแรก อ่าน [ขั้นตอนและผลตรวจล่าสุด](LINE-SETTINGS-TAB.md) ข้อมูล env-only ในเอกสารเก่าให้ใช้คู่มือ LINE ฉบับอัปเดตแทน

อัปเดต 3 ธันวาคม 2569 (Asia/Bangkok)

รวมโค้ดกลับ `D:/CK Recycle` แล้ว โดยตรวจ baseline และ `git apply --check` ก่อนรวม รักษางานค้างเดิมไว้ ผลทดสอบมาจากสำเนาแยกที่ตรวจว่าไฟล์งานนี้ตรงกับโปรเจกต์ปลายทาง ไม่ได้เปลี่ยน branch/commit งานค้างของต้นฉบับ ไม่ได้ apply migration ลงฐานข้อมูลจริง และยังไม่ deploy

## สิ่งที่พัฒนาแล้ว

- ใช้ล็อกอิน CK Recycle เดิม แยก editor (พนักงาน) และ admin; ตรวจสมาชิกที่ active ซ้ำฝั่ง server ทุกธุรกรรม
- พนักงานสร้าง/แก้ร่าง ส่งคำขอ ดูรายการของตน และเปิดหลักฐานที่มีสิทธิ์
- แอดมินดูคิวรอโอน ส่งกลับ/ยกเลิกพร้อมเหตุผล แนบสลิป และยืนยันโอน
- ประวัติการจ่ายเก็บ record เดิม ผู้ยืนยัน เวลาโอน เวลาบันทึก และ audit; ไม่ออกบิล FlowAccount ซ้ำ
- สร้างคำขออิสระ หรือสร้างจากบิล CK ที่ส่งสำเร็จและมีสถานะ active พร้อมบัญชีครบถ้วน; snapshot และล็อกข้อมูลผู้รับ/บัญชี/ยอดจากบิล
- ป้องกันคำขอซ้ำจากบิลเดียวกัน รวมคำขอที่จ่ายแล้ว; ตรวจ source version/ยอด/สถานะซ้ำก่อนส่งและยืนยัน
- version checks, row locks, idempotency keys, audit และ outbox อยู่ใน transaction เดียวกัน
- ไฟล์ JPEG/PNG/PDF ส่วนตัวสูงสุด 4 MiB ต่อไฟล์ ตรวจ signature เบื้องต้นและให้ดาวน์โหลดผ่าน authorization; เก็บ bytes ใน PostgreSQL ไม่ใช่ public URL หรือ disk ชั่วคราว
- retry การ upload ไฟล์เดิม deduplicate ด้วย hash/type/uploader/payment; รองรับสูงสุด 5 ไฟล์ต่อประเภท และเลือกสลิปที่ผู้ยืนยันเป็นผู้อัปโหลด
- LINE settings, verified webhook, candidate group, Flex URI buttons, outbox worker พร้อม backoff/lease/fencing/stable retry key
- ยังไม่มี OA: ปิดส่ง LINE โดยปริยาย แสดงรายการตั้งค่าที่ยังขาด งานเดิมที่ disabled ไม่ถูกส่งย้อนหลังอัตโนมัติ
- รักษา returnTo หลัง login และเปลี่ยนรหัสผ่านครั้งแรก ปฏิเสธ open redirect; เปิดลิงก์ LINE ด้วย GET ไม่เปลี่ยนเป็น paid

## บิลและสลิปอยู่ที่หน้าไหน

| ผู้ใช้ | หน้า | ข้อมูล |
| --- | --- | --- |
| พนักงาน | `/payments/mine` | คำขอของตนเองทุกสถานะ ใช้ตัวกรองโอนแล้ว |
| พนักงาน/แอดมิน | `/payments/new` | สร้างคำขออิสระ |
| ผู้มีสิทธิ์บิล | `/payments/new?sourceDocumentId=<uuid>` | ข้อมูลจากบิลเดิมที่ผ่าน policy; เข้าได้จากปุ่มในรายละเอียดบิล |
| แอดมิน | `/payments` | คิวรอโอนและตัวกรอง |
| แอดมิน | `/payments/history` | ประวัติการจ่าย ค่าเริ่มต้นโอนแล้ว |
| เจ้าของ/แอดมิน | `/payments/<uuid>` | ข้อมูลเต็ม เอกสาร สลิป ประวัติ และ reference บิลต้นทาง |
| แอดมิน | `/settings/line` | readiness กลุ่มที่ตรวจ webhook แล้ว เปิด/ปิดแจ้งเตือน |

เมื่อยืนยัน บันทึก `payment_requests.status=paid`, `paid_by`, `paid_at`, `confirmed_at`, `slip_attachment_id`; ไฟล์อยู่ `payment_attachments.content` และประวัติอยู่ `payment_events` บิลต้นทางใน `receiving_documents` ยังคงเดิม

## วิธีเปิดทดสอบในเครื่อง

ใช้ checkout ที่ติดตั้ง dependencies แล้ว หรือรัน `npm ci` ด้วย Node ที่รองรับ โปรเจกต์เดิมแนะนำ Node22+ รอบนี้ทดสอบบน Node25.2.1

```powershell
npm run dev:mock
```

เปิด `http://127.0.0.1:3000/api/auth/signin` เลือกผู้ทดสอบในเครื่อง ใส่ `mock-user` สำหรับแอดมิน หรือ `mock-editor` สำหรับพนักงาน จากนั้นเปิด `/payments` หรือ `/payments/mine` การ login แบบทดสอบใช้เฉพาะ development/mock ไม่เปิดบน hosting หรือ production build

ข้อมูล local mock ปกติอยู่ `.local/mock-db` ส่วน automated E2E ใช้ CK_E2E และฐานข้อมูล in-memory ที่แยก ไม่ใช้ข้อมูลจริง หาก port3000 ไม่ว่างให้ตั้ง CK_PORT ก่อนเริ่ม server อย่ารัน helper หลายตัวที่ใช้ DB socket54329 พร้อมกัน

การใช้งานจริงใช้ `/login` และบัญชีบริษัทเดิม หน้า `/account` ให้ admin สร้าง/ปิดบัญชีและ reset รหัสผ่าน ไม่สร้างรหัสผ่าน production เริ่มต้นไว้ใน source บัญชี password ที่ใช้ใน E2E เป็น fixture สังเคราะห์เฉพาะ in-memory test เท่านั้น

## โครงสร้างและคำสั่งตรวจ

- `lib/payments/model.ts`: input และ capabilities
- `lib/payments/service.ts`: ธุรกรรม สิทธิ์ source snapshot idempotency audit/files/outbox
- `lib/payments/http.ts`, `storage.ts`: guard, body limits, file inspection
- `lib/payments/line.ts`, `line-worker.ts`: LINE message/signature/transport/worker
- `app/api/payments/`, `app/api/settings/line/`, `app/api/line/webhook/`: endpoints
- `components/payments/`, `app/payments/`, `app/settings/line/`: หน้าจอ
- `migrations/011_payments.sql`, `012_payment_sources.sql`: schema ใหม่แบบ additive

```powershell
npm run typecheck
npm test
npm run test:migrations
npm run build
npm run test:e2e
```

เครื่องที่ยังไม่มี Playwright Chromium แต่มี Edge สามารถใช้:

```powershell
$env:CK_BROWSER_CHANNEL='msedge'
npm run test:e2e
```

ชุดทดสอบต้องไม่มี .env ที่ชี้ production และไม่มี credentials LINE จริง การรันทดสอบรอบส่งมอบใช้ local fixture/fake network เท่านั้น

## การเชื่อม LINE หลังมี OA

ทำตาม [คู่มือตั้งค่า LINE](PAYMENTS-LINE-SETUP.md) ตั้ง runtime secrets ฝั่ง server, APP_BASE_URL แบบ HTTPS, LINE_WORKER_ENABLED และ APP_COMPANY_ID ตามบริษัท

Webhook ต้องเข้าถึงจาก LINE ได้และตรวจ raw-body signature เปิดบอตเข้ากลุ่มทดสอบ ให้แอดมินเลือก candidate group ที่หน้า settings แล้วเริ่ม durable worker แยกจากเว็บ:

```powershell
npm run worker:payments
```

ใช้ `-- --once` สำหรับ scheduled runner ปุ่มแจ้งโอนแล้วใน Flex เป็น URI ไปเว็บที่ต้อง login ไม่ใช่คำสั่งโอนเงินจริง ไม่ต้องเปิด LINE Login/LIFF สำหรับรุ่นนี้

สถานะ accepted หมายถึง LINE รับคำขอ ไม่ใช่ทุกคนได้รับ/อ่านแล้ว ถ้ากลุ่มหรือ config เปลี่ยน ให้หยุด/รอ worker ก่อนเปลี่ยน และไม่ replay งานเก่าอัตโนมัติ

## ขั้นตอนก่อนใช้งานจริงที่ยังต้องทำ

1. ยังไม่มี LINE OA จึงยังไม่ยืนยัน webhook Verify, Flex validator, push และ in-app browser ด้วยบริการจริง
2. ต้องระบุและตรวจ production source ปัจจุบันของ ck-recycle.vercel.app ตาม AGENTS.md ก่อน deploy ห้ามใช้ snapshot เก่าแทน source live
3. ทดสอบ migrations บน PostgreSQL staging จริง; runner ปัจจุบันมี staging guard ห้ามถอดเพื่อรัน production ให้จัด production migration path ที่ตรวจ target ชัดเจน
4. ทดสอบ concurrent confirmation บน PostgreSQL จริง, backup/restore DB รวม bytea files, จำกัด DB/bucket growth และกำหนด retention ตามงานจริง
5. เตรียม hosting/monitor ของ worker ที่รันต่อเนื่องหรือ schedule ได้จริง ไม่ใช้ unawaited HTTP callback
6. ทดสอบมือถือ iOS/Android จริงและ in-app browser ของ LINE; automated viewport/Edge tests ไม่แทน physical device UAT
7. ทดสอบ production request body cap/runtime region/timeouts ตาม hosting จริง แม้กำหนด cap4MiB ไว้ต่ำกว่า request capทั่วไปแล้ว
8. บิลที่ผูกใช้สถานะ FlowAccount ที่ cache ใน CK เท่านั้น ไม่ตรวจ upstream อัตโนมัติ ผู้ปฏิบัติงานต้องตรวจและยืนยัน freshness policy ก่อนจ่าย ถ้าสถานะถูก refresh แล้ว version เปลี่ยน คำขอเก่าถูกปฏิเสธ ให้ยกเลิกและสร้างจากข้อมูลล่าสุด
9. กระบวนการแก้ไขกรณียืนยันจ่ายผิดต้องกำหนดก่อนเปิดจริง ตอนนี้ paid เป็น read-only ไม่ reset หรือ overwrite หลักฐานผ่าน API นี้

## สิ่งที่ระบบไม่ได้ทำ

ไม่สั่งโอนธนาคาร ไม่ตรวจความแท้สลิปกับธนาคาร ไม่บันทึกการชำระเข้า FlowAccount ไม่รองรับ partial payment และไม่รับประกัน delivery/read ใน LINE

File inspection ตรวจ magic bytes เบื้องต้น ไม่ใช่ antivirus หรือ full document parser; download เป็น attachment พร้อม nosniff/CSP และต้องมี session/สิทธิ์ทุกครั้ง หากต้อง preview หรือสแกน malware ต้องเพิ่มงานที่แยกและทดสอบก่อนเปิดใช้

## การเผยแพร่และ rollback

รอบนี้เตรียม source และทดสอบในสำเนาที่แยกจากงานค้างเดิม ยังไม่เปลี่ยนฐานข้อมูลจริงและยังไม่ deploy ให้เก็บรายงานผลล่าสุดพร้อม commit/patch ของงานนี้

ใช้ migration แบบเพิ่มตาราง/คอลัมน์ ไม่แก้ไฟล์ที่ apply แล้ว การ rollback ให้ปิดเมนู/feature และหยุด worker เก็บ paid/audit/files ไว้ ห้าม restore DB ทับธุรกรรมจ่ายที่เกิดหลัง backup โดยไม่ reconcile

รักษา `.receipt-list-entry` action column และ `.draft-delete` no-wrap ตาม AGENTS.md หลัง deploy จริง ยังต้องตรวจ live CSS อีกครั้ง แม้ source และ local regression ไม่ได้แก้ส่วนนี้

## ผลการตรวจ

อ่าน [รายงานการทดสอบและสถานะ release](PAYMENTS-VERIFICATION.md) สำหรับผลรันจริงและข้อจำกัด ไม่ใช้การมี test file แทนหลักฐานว่ารันผ่าน
