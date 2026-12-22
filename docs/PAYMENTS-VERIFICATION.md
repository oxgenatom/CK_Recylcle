# ผลตรวจโมดูลรายการจ่ายเงิน

อัปเดต 7 ธันวาคม 2569: เพิ่มแท็บ LINE และ encrypted credentials แล้ว รายงานด้านล่างเป็นผลรอบ3ธันวาคม อ่านผลรอบล่าสุดและข้อจำกัด full regression ที่ [LINE-SETTINGS-TAB.md](LINE-SETTINGS-TAB.md) รอบล่าสุด unit67ผ่านและ settings/login E2E8ผ่าน แต่ full46ไม่ได้ผ่านครบเนื่องจาก PGlite protocol errors จึงยังต้อง staging PostgreSQL ก่อน release

วันที่ 3 ธันวาคม 2569 (Asia/Bangkok)

## ฐานโค้ดที่ตรวจ

พัฒนาและทดสอบใน `D:/work/ck-payment-system` branch `codex/payment-line` ซึ่งสำเนา tracked/untracked source จาก working tree `D:/CK Recycle` รวมงานที่ยังไม่ commit ณ จุดเริ่มต้น ไม่ใช่ checkout ของ HEAD เก่าเพียงอย่างเดียว ต้นทางอ้างอิง HEAD `2d5a23a0c2a2a06260e5dd49ac15dab7b857a8ee` แต่ working tree มีการเปลี่ยนแปลงเพิ่มเติม จึงเก็บ baseline snapshot แยกใน repository สำหรับงานนี้

ไม่มีการคัดลอก .env.local, secrets, .local databases, .vercel หรือ deployment artifacts ไม่มีการส่ง LINE จริง โอนเงิน หรือแก้ข้อมูล production

## ตรวจล็อกอินและสิทธิ์

- Unit ทดสอบ salted scrypt, รหัสผิด/ถูก, malformed hashes, ความยาวรหัสผ่าน
- E2E ใช้ฟอร์ม username/password จริง: admin login กลับหน้าที่ LINE ชี้, GET ไม่เปลี่ยน paid
- E2E พนักงานเปลี่ยนรหัสผ่านครั้งแรก → logout → login ใหม่ → กลับหน้าเดิม ตรวจ editor role และปฏิเสธ LINE settings
- ทดสอบ private owner scope, cross-company/environment, disabled membership, role ไม่ได้สืบทอดจาก sender/review permission
- ทดสอบ safe returnTo ป้องกัน external redirect

## ตรวจ workflow และการเก็บบิล

- สร้าง/แก้/ส่ง/ส่งกลับ/ยกเลิกและยืนยันพร้อมสลิป
- ตรวจ leading-zero account และเงินทศนิยม 2 ตำแหน่ง
- ตรวจ expected version, repeated idempotency key, changed payload rejection และ paid event ครั้งเดียว
- จำลอง audit failure แล้วยืนยันว่า paid/outbox rollback พร้อมกัน
- ทดสอบ upload retry dedupe, unauthorized file download และ data persistence หลัง reload
- ทดสอบสร้างจากบิลเดิม การ prefill/ล็อกข้อมูล การส่งคำขอซ้ำ การเปลี่ยน/ยกเลิกต้นทางและการแยก scope
- UI จริงสร้างรายการ → ส่ง → admin upload → confirm → รายการ paid/สลิป/audit

## ตรวจ LINE และตัวส่งเบื้องหลัง

- ตรวจ signature ของ raw body และการแก้ payload
- Flex ซ่อนเลขบัญชีและใช้ URI ไปหน้าที่ต้อง login
- Injected fetch ทดสอบ accepted/duplicate accepted/429/5xx/permanent error/timeout โดยไม่มี network จริง
- ตรวจ lease fencing, immutable payload, stable retry key, backoff, runtime company/environment scope และ suppress pending event ที่ล้าสมัย
- ไม่มี OA/config: worker ออกก่อน import/open DB ไม่มีการส่งข้อความ
- ทดสอบ worker SQL กับ PGlite และ migrations จริง: claim/lease takeover/retry/accepted/scope/config suppression ผ่าน พบและแก้ความต่างของลำดับ JSON keys หลังเก็บ JSONB โดย serialize แบบ canonical เพื่อให้ body ทุก retry คงที่

## ตรวจ migrations

`npm run test:migrations` ผ่าน: 13 migration files รวม 011 และ 012 ติดตั้งในฐานข้อมูลทดสอบใหม่ รันซ้ำไม่เปลี่ยน ledger และ provision membership ได้

## ตรวจ UI และ regression

`CK_BROWSER_CHANNEL=msedge npm run test:e2e`: **42 ผ่าน / 0 ไม่ผ่าน** บน mobile390 และ tablet1024 (Edge headless) รวมงาน catalog, receiving, reports, review, background submission, payment/login/source-linked flows

Payment UI เพิ่ม overflow checks ที่ desktop1280 และ narrow-mobile320 พร้อมภาพ paid state; ตรวจภาพมือถือจริงจาก screenshot แล้ว อ่านชื่อ บัญชี ยอด หลักฐาน และประวัติได้ ไม่มี horizontal clipping

ไม่ได้แก้ global CSS หรือ receipt row/draft-delete markup ของระบบเดิม มีเพียงเพิ่ม navigation และ section สร้างคำขอจากบิล หลัง deploy จริงยังต้องตรวจ live CSS ตาม AGENTS.md

ก่อนผ่านพบ stale test expectations ของระบบเดิมเรื่อง no-VAT default, auto reference และ fixed buyer จึงปรับเฉพาะ assertions/locator ให้สอดคล้องกับพฤติกรรมปัจจุบัน ไม่ได้เปลี่ยนธุรกิจเหล่านี้เพื่อให้ test ผ่าน; เพิ่มธนาคารสมมติเฉพาะ CK_E2E fixture เพื่อทดสอบ linked source

## ตรวจ type/build/dependencies

- `npm run typecheck`: ผ่าน
- `npm run build`: ผ่านบน Next16.5.0 หลัง rerun ด้วยสิทธิ์ที่สร้าง .next ได้; ไม่ได้ deploy
- Dependencies เดิม npm audit พบ Next critical และ Zod high อัปเดตใน source งานนี้เป็น Next/@next-env16.5.0 และ Zod รุ่นที่แก้แล้ว npm install audit รายงาน **0 vulnerabilities** ณ ตอนติดตั้ง ไม่ถือเป็นการรับประกันความปลอดภัยทุกกรณี
- `git diff --check`: ผ่าน
- `scripts/check-secrets.ts`: heuristic/exact-configured-secret scan ผ่าน; ไม่ใช่การรับประกันว่าไม่มี secret ทุกชนิด

## ผล unit/service ล่าสุด

`npm test` ผ่าน **65 tests / 0 failures** หลังจำกัด bank fixture เฉพาะ E2E และเพิ่ม real-schema worker integration

หลังแยก bank fixture รันทดสอบ source-linked UI ซ้ำเฉพาะส่วนผ่าน **2/2** บนมือถือ/แท็บเล็ต พบ warning จาก local PGlite socket adapter “Received unexpected commandComplete message from backend” ระหว่าง dev server แม้ assertions ผ่าน ยังไม่สรุปว่าเป็นพฤติกรรม PostgreSQL production ต้องเฝ้าดูและทดสอบซ้ำบน staging PostgreSQL ตาม gate ก่อน release

## สิ่งที่ยังไม่ได้ยืนยัน

ไม่มี LINE OA จึงยังไม่ได้ Verify webhook/Flex validator/push/in-app browser ด้วย LINE จริง ไม่ได้ทำ production migration หรือ deployment ไม่ได้ทดสอบ simultaneous row-lock contention บน PostgreSQL server จริง ไม่ได้ทดสอบ backup/restore production หรือ iOS/Android จริง

สถานะบิลต้นทางเป็น cached FlowAccount status ไม่ใช่ fresh bank/FlowAccount settlement confirmation ต้องตกลง freshness policy ก่อนเปิดใช้เงินจริง

## สถานะส่งมอบ

ตรวจ baseline ของ 47 paths ก่อนรวมกลับต้นฉบับ: ไม่มี conflicts; `git apply --check` ผ่านและ apply สำเร็จ ตรวจเทียบเนื้อหาไฟล์งานนี้ระหว่างสำเนาทดสอบกับ `D:/CK Recycle` แล้วตรงกัน (ไม่นับ CRLF/LF) รักษางานค้างและ Git branch/index เดิมของต้นฉบับไว้

โค้ดพร้อมทดสอบและเตรียมเชื่อมบริการจริงตาม [handoff](PAYMENTS-HANDOFF.md) และ [LINE setup](PAYMENTS-LINE-SETUP.md) การพัฒนาในเครื่องและการทดสอบจำลองแยกจากการอนุมัติ live release ไม่มีข้อความว่าเปิดใช้งาน production สำเร็จ
