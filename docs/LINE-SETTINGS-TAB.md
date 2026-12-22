# แท็บตั้งค่า LINE ในหน้าบัญชี

7 ธันวาคม 2569 — เปลี่ยนจากการกรอก Token/Secret ผ่าน dashboard ของ hosting ทุกครั้ง เป็นหน้า `/account` → **ตั้งค่า LINE** เฉพาะแอดมิน

## การใช้งาน

แท็บหน้าตั้งค่า: บัญชีและรหัสผ่าน / ธนาคารผู้จำหน่าย / พนักงาน / ตั้งค่า LINE พนักงานทั่วไปเห็นเฉพาะแท็บตามสิทธิ์ ผู้เปลี่ยนรหัสผ่านครั้งแรกยังต้องเปลี่ยนให้เสร็จก่อนเข้าตั้งค่าอื่น

ใน LINE กรอก Channel access token, Channel secret และ URL ระบบแบบ HTTPS แล้วบันทึก ช่องค่าลับใช้ password และถูกล้างหลังบันทึก API ไม่ส่ง plaintext/ciphertext หรือส่วนท้ายของ Token กลับมา เว้นว่างเพื่อเก็บค่าเดิม มีสถานะความพร้อมและปุ่มคัดลอก Webhook

เก็บ encrypted credentials ใน `payment_line_credentials` (migration013) ใช้ AES-256-GCM nonceใหม่แต่ละครั้งและ AAD บริษัท/โหมด/environment/ประเภทค่า การบันทึกตรวจสมาชิก active admin ซ้ำใน transaction และผูกบริษัทจาก session เท่านั้น

## ตั้งเซิร์ฟเวอร์ครั้งแรก

- Apply migration013 ใน target ที่ตรวจแล้ว
- ตั้ง `LINE_SETTINGS_ENCRYPTION_KEY` เป็นค่าลับ Base64 จากข้อมูลสุ่ม32ไบต์ **ค่าเดียวกันบนเว็บและ Worker** แยกจากฐานข้อมูลและไม่ใช้ auth secret แทน
- ตั้ง company/scope/database guard เดิม และ `PAYMENT_LINE_WORKER_ENABLED` ตามความพร้อม เริ่ม Worker จริงตามคู่มือ
- Deploy/restart รุ่นนี้ก่อน แท็บจะยังไม่ปรากฏในเว็บ production เก่าจนกว่าจะ deploy ไม่ได้มีการตั้ง key หรือใช้ Token จริงจากภาพในงานนี้

หลัง bootstrap เปลี่ยน Token/Secret จากหน้าเว็บได้ Worker โหลด DB ต่อ batch และ webhook ใช้ Secret จาก DB แบบ scoped เก็บ keyเดิมให้ปลอดภัยเพื่ออ่าน ciphertext หลัง restart/restore ห้าม rotate key โดยไม่ได้ re-encrypt

## การเปลี่ยนค่าและคิวเดิม

ทุกครั้งที่บันทึกข้อมูลเชื่อมต่อจะปิดการแจ้งเตือนและเพิ่ม config version คิว queued/retry เก่าถูก suppress เมื่อ credential เปลี่ยน จะล้าง approved/candidate groups ให้ยืนยันกลุ่มใหม่ การส่ง HTTP ที่เริ่มแล้วหยุดย้อนหลังไม่ได้

Worker อ่าน config version ก่อน/หลังโหลด credential และ fence การ claim/pre-send จึงไม่ใช้ Token รุ่นเก่าไปส่งงาน config รุ่นใหม่ Webhook ตรวจ signature และเขียน candidate ภายใต้ company lock เดียวกับการเปลี่ยน credential เพื่อกัน event ของบอตเก่ากลับมาเพิ่มกลุ่มหลัง reset

## การตรวจ

เพิ่ม tests สำหรับ encryption/AAD/wrong-key/no-fallback/blank preserve/admin revocation/rollback และ worker อ่าน Token+origin ที่บันทึกใน DB โดยใช้ fake fetch รวมถึง rotate credential ระหว่าง batch

E2E ทดสอบแอดมินบันทึกจากฟอร์ม ช่องถูกล้าง API ไม่มีค่าลับ พนักงานไม่มีสิทธิ์ webhook ตรวจด้วย DB Secret และ old signature ใช้ไม่ได้หลังเปลี่ยน Secret ไม่มีการส่งข้อความ LINE จริงในการทดสอบนี้

### ผลทดสอบรอบนี้

- `npm test`: 67 ผ่าน / 0 ไม่ผ่าน รวม credential encryption และการเปลี่ยนค่าระหว่าง worker batch
- `npm run typecheck` และ `npm run build`: ผ่าน
- `npm run test:migrations`: ผ่าน ทั้งสร้างฐานข้อมูลทดสอบใหม่และรันซ้ำ รวม migration013
- E2E เลือกเฉพาะ settings+password-login+payments ก่อน hardening สุดท้าย: 16 ผ่าน; รันทดสอบ settings+password-login ใหม่หลังแก้ rotation locks/version fence: **8 ผ่าน / 0 ไม่ผ่าน** บนมือถือและแท็บเล็ต
- รอบ full regression 46 กรณี **ไม่ได้ผ่านครบ**: หยุดหลัง PGlite socket adapter เกิด unexpected parseComplete/commandComplete และ API เดิมเริ่มตอบ503 เป็นข้อจำกัดที่พบจาก mock infrastructure จึงไม่อ้างผลชุดรวมว่าเสร็จสมบูรณ์ ต้องทดสอบ regression และ concurrency บน PostgreSQL staging จริงก่อน release
- ตรวจภาพหน้าจอมือถือแล้ว ไม่มีค่าลับเดิมแสดงในช่อง; `git diff --check` และ secret scan ผ่าน (heuristic ไม่ใช่การรับประกัน)

ยังไม่ตั้งค่าบริการจริง ไม่ใช้ Token จากภาพ ไม่ deploy และไม่ migrate production การเผยแพร่ต้อง resolve source ของ deployment ปัจจุบันตาม AGENTS.md และตั้ง encryption key ครั้งแรกบนทั้งสองบริการก่อน
