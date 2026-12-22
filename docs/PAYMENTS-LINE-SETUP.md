# การตั้งค่า LINE สำหรับรายการจ่ายเงิน

สถานะอัปเดต 7 ธันวาคม 2569: ผู้ใช้สร้าง OA/กลุ่มแล้ว มีแท็บกรอกค่าที่หน้า `/account` → “ตั้งค่า LINE” สำหรับแอดมิน ยังไม่เชื่อมบัญชีจริงหรือส่งข้อความจริงจากงานพัฒนานี้

## สิ่งที่ระบบทำ

- สร้างคำขอและยืนยันการโอนในเว็บได้แม้ LINE ยังไม่พร้อม
- การแจ้งเตือนปิดเริ่มต้น งานที่เกิดขณะปิดเป็น disabled และไม่ replay เข้ากลุ่มในภายหลัง
- หน้า `/settings/line` ให้แอดมินดู checklist ค่าที่ขาด กลุ่มที่พบจาก verified webhook และเปิด/ปิดการแจ้งเตือน
- Token/Secret กรอกผ่านแท็บแอดมินได้แล้ว เก็บใน DB แบบ AES-256-GCM และหน้าเว็บไม่อ่านค่ากลับ เว้นช่องว่างเพื่อรักษาค่าเดิม หากยังไม่มี DB override จะใช้ runtime environment เดิมได้ ไม่ต้องส่งความลับในแชต
- ข้อความ Flex มีเลขที่ ผู้รับ ธนาคาร บัญชีปิดบางส่วน ยอด และปุ่มดูรายละเอียด/แจ้งโอนแล้ว ปุ่มเป็น URI ไปเว็บที่ต้อง login ไม่มีการโอนหรือเปลี่ยนสถานะผ่าน GET
- สถานะ accepted หมายถึง LINE รับคำขอ ไม่ใช่ยืนยันสมาชิกได้รับหรืออ่านแล้ว

## บิล เอกสาร และสลิปในรุ่นนี้

- คำขอจ่ายสร้างได้แบบอิสระ หรือเลือกสร้างจากบิล CK ที่ส่งสำเร็จ (`synced`) และมีสถานะเอกสารที่เก็บในระบบเป็น `active` โดยผู้ใช้อยู่ใน scope ที่อ่านบิลนั้นได้
- แบบผูกบิลจะเก็บ ID/เวอร์ชันและ snapshot ผู้รับ บัญชี ยอด พร้อมป้องกัน active payment ซ้ำต่อบิล การส่งและยืนยันตรวจเทียบ source ปัจจุบันอีกครั้ง หากต้นทางเปลี่ยนต้องยกเลิกคำขอและสร้างใหม่จากข้อมูลล่าสุด
- สถานะเอกสารต้นทางเป็น **ข้อมูลที่ sync/cache อยู่ในฐานข้อมูลเว็บ** ไม่ได้เรียก FlowAccount ใหม่อัตโนมัติก่อนยืนยันโอน ต้อง refresh สถานะเอกสารตามขั้นตอนระบบเดิมก่อนดำเนินการ และตรวจบิลจริงกับแอดมิน โดยเฉพาะกรณีมีการยกเลิกเอกสารนอกเว็บ ห้ามอ้างว่า source policy นี้ยืนยันสถานะ upstream แบบ real time
- บิลจ่ายและประวัติเก็บใน PostgreSQL; รุ่นนี้เก็บไฟล์ JPEG/PNG/PDF เป็น private PostgreSQL `bytea` พร้อม metadata และตรวจสิทธิ์ทุกครั้งก่อนดาวน์โหลด สูงสุด **4 MiB ต่อไฟล์** เพื่อเผื่อ multipart overhead ภายในขนาด request ของ hosting เอกสารประกอบและสลิปแต่ละชนิดสูงสุด 5 ไฟล์
- การใช้ private DB bytes เป็น MVP แทน private object storage ที่เสนอใน handoff ต้องรวมไฟล์ไว้ใน backup/restore และติดตามขนาด DB หากปริมาณมากให้ย้ายผ่าน adapter ไป private object storage โดยรักษา attachment ID/authorization เดิม
- ยืนยันแล้วรายการเดิมปรากฏในประวัติการจ่าย/รายการของฉัน พร้อมสลิปและเวลา ไม่สร้างบิลรับสินค้าหรือ FlowAccount ซ้ำ

## Environment

| ชื่อ | ค่า |
| --- | --- |
| LINE_SETTINGS_ENCRYPTION_KEY | กุญแจ Base64 ของข้อมูลสุ่ม32ไบต์ ตั้งเป็น secret ครั้งแรกบนเว็บและ Worker ให้เหมือนกัน |
| LINE_CHANNEL_ACCESS_TOKEN | ทางเลือกเดิม: runtime secret; แนะนำกรอก Token ใหม่ในแท็บตั้งค่าแทน |
| LINE_CHANNEL_SECRET | ทางเลือกเดิม: runtime secret; แนะนำกรอก Secret ในแท็บตั้งค่าแทน |
| APP_BASE_URL | กรอก HTTPS origin ในแท็บได้ หรือใช้ค่า runtime เดิม ไม่มี path/query/userinfo |
| PAYMENT_LINE_WORKER_ENABLED | `true` เมื่อพร้อมให้ worker ส่งจริง; ไม่ตั้ง/false จะไม่ส่ง |
| APP_COMPANY_ID | บริษัทเดียวกับ runtime บัญชีและฐานข้อมูล |
| FLOW_MODE / FLOW_ENVIRONMENT | ใช้ scope เดิมของระบบ เพื่อแยก mock/live และ sandbox/production |

การตั้ง `PAYMENT_LINE_WORKER_ENABLED=true` แสดง configuration intent ไม่ได้พิสูจน์ว่า process worker ออนไลน์ ต้องตรวจ process/monitoring ของ hosting เพิ่ม

## ขั้นตอนเจ้าของระบบเมื่อมี OA

### ตั้งครั้งแรกก่อนใช้แท็บ

1. ติดตั้ง migration `013_line_credentials.sql` ต่อจาก migrations เดิมใน target ที่ตรวจสอบแล้ว ห้ามปิด staging/production target guards
2. ผู้ดูแลสร้าง secret สุ่ม32ไบต์และ encode Base64 แล้วตั้ง `LINE_SETTINGS_ENCRYPTION_KEY` ค่าเดียวกันบนเว็บและ Worker เก็บ key แยกจาก DB และสำรองอย่างปลอดภัย ห้ามตั้ง NEXT_PUBLIC_ หรือกรอก key นี้ในช่อง Token/Secret
3. Restart/deploy เว็บและ Worker ตามแพลตฟอร์ม หลังจากนี้ไม่ต้องแก้ environment ทุกครั้งที่เปลี่ยน Token/Secret หาก key ยังไม่พร้อมหน้าเว็บจะปิดปุ่มบันทึกค่าลับ
4. ตั้ง `PAYMENT_LINE_WORKER_ENABLED=true` เมื่อพร้อมใช้งาน worker flag เป็นเพียง gate ต้องเริ่ม process Worker จริงด้วย

### กรอกจากหน้าระบบ

1. แอดมินเปิด `/account` → **ตั้งค่า LINE** (หรือ `/settings/line`)
2. กรอก **Channel access token ใหม่**, **Channel secret**, **URL ระบบแบบ HTTPS** แล้วกด **บันทึกข้อมูลเชื่อมต่อ** ช่องค่าลับจะถูกล้างทันทีและแสดงเพียง “ตั้งค่าแล้ว” กรอกช่องเดิมว่างไว้เมื่อต้องการรักษาค่าเดิม
3. คัดลอก Webhook URL ไป LINE Developers เปิด Use webhook และ Verify ส่งข้อความในกลุ่มเพื่อให้ปรากฏ candidate จาก verified event
4. เลือกกลุ่มและเปิดแจ้งเตือน ระบบจะอนุญาตเมื่อ config ครบและ worker flag เปิดแล้ว
5. การบันทึกข้อมูลเชื่อมต่อปิดแจ้งเตือนและยกเลิกคิวเก่าที่ยังไม่ส่งโดยตั้งใจ ถ้า Token/Secret เปลี่ยน จะล้างกลุ่มที่ผูกไว้ ต้องรับ verified event และเลือกกลุ่มใหม่ ไม่ replay ข้อความเก่า

ค่าใน DB มีสิทธิ์เหนือค่า environment เว็บและ Worker อ่านค่าเดียวกันตามบริษัท/โหมด/environment และ Worker โหลดใหม่ทุก batch หากมี ciphertext แต่ key หายหรือผิด ระบบจะไม่ fallback ไปส่งด้วย token เก่าใน environment กุญแจเข้ารหัสห้ามเปลี่ยนโดยไม่มีแผน re-encrypt/restore ที่ทดสอบแล้ว

### ลำดับเชื่อมต่อและทดสอบจริง

1. สร้าง LINE Official Account เปิด Messaging API และเปิด Allow bot to join group chats ใน LINE Developers Console
2. ตั้ง key/runtime ครั้งแรกและกรอก Token/Secret/URL ผ่านแท็บตามขั้นตอนข้างต้น โดยใช้กลุ่มทดสอบก่อน
3. ตั้ง webhook URL `{APP_BASE_URL}/api/line/webhook` เปิด Use webhook แล้วกด Verify รองรับ events=[] ไม่มีการส่งข้อความตอบ
4. Webhook ต้องเข้าถึงได้ผ่าน HTTPS โดยไม่ติด deployment/browser access gate เฉพาะ route นี้ตรวจ signature แทน session ห้ามยกเลิก login ของทั้งแอป
5. เชิญ OA เข้ากลุ่มทดสอบ เมื่อเกิด verified join/message event จะปรากฏ groupId candidate ในหน้า settings กลุ่มยังไม่ถูกอนุมัติอัตโนมัติ
6. แอดมินตรวจเลือกกลุ่มที่ถูกต้องและบันทึกเปิดการแจ้งเตือน เมื่อ environment ครบเท่านั้น
7. เริ่ม durable worker บนบริการที่รันต่อเนื่องได้ จาก checkout เดียวกับเว็บ:

```powershell
node node_modules/tsx/dist/cli.mjs scripts/payment-notification-worker.ts
```

สำหรับ controlled scheduled runner ใช้ `--once` แล้วให้ scheduler เรียกซ้ำ ทั้งสองแบบต้องมี DATABASE_URL/TLS และ environment ถูกต้อง ไม่ใช้ background promise ใน HTTP route

Worker ตรวจ readiness และ APP_COMPANY_ID ก่อน import/open DB จากนั้นเรียก `verifyRuntimeTarget(db())` เช่นเดียวกับ auth/submission worker ก่อนแตะคิว ค่า CK_DB_ENVIRONMENT, CK_STAGING_DB_HOST/NAME หรือ CK_PRODUCTION_DB_HOST/NAME ต้องตรงกับ target guard เดิม ห้ามปิด guard เพื่อให้ worker เริ่มได้

8. เมื่อผู้ใช้สั่งทดสอบกลุ่มนั้นแล้ว สร้างรายการทดสอบใหม่ ตรวจ notification และกด URI ไปเว็บ login แอดมิน แนบสลิปทดสอบ และยืนยัน ตรวจประวัติ/ข้อความ paid จากนั้นจึงบันทึกผล live UAT ว่าผ่านหรือไม่
9. ตรวจ Flex payload กับ LINE validation endpoint ในขั้น live setup ที่ได้รับอนุญาต; unit test local ไม่ใช่ผลผ่าน validator จริง

## การส่งซ้ำและกรณีผิดพลาด

- submit/paid และ outbox เกิด transaction เดียวกัน worker claim ด้วย row lock/lease และ lease token ป้องกัน worker เก่าเขียนผลทับ
- payload snapshot ตอนเกิด event; ก่อนส่งครั้งแรกจะบันทึก Flex ที่สร้างไว้ใน `_lineMessage` และใช้ payload/retry UUID เดิมทุก retry
- Transport เรียง JSON object keys แบบคงที่ทุกครั้ง รวมครั้งแรก เพื่อให้ body เหมือนเดิมแม้ PostgreSQL `jsonb` เปลี่ยนลำดับ keys ตอนอ่านกลับ
- timeout/429/5xx ใช้ exponential backoff สูงสุดหนึ่งชั่วโมง จำกัด 12 attempts และหยุดก่อน retry-key window 24 ชั่วโมง (กำหนด 23 ชั่วโมง) ไม่สร้าง key ใหม่เงียบ ๆ
- 4xx ถาวรเปลี่ยน failed ให้แอดมินแก้ config ไม่มี API resend ที่เปลี่ยน key เอง
- ถ้ารายการไม่ pending หรือเวอร์ชันเปลี่ยนแล้ว จะ suppress submitted event เก่า
- แก้ settings จะ suppress queued/retry ของ config เก่า ไม่ส่งย้อนหลังเมื่อเปิดใหม่ งานที่ส่งออก network ไปแล้วอาจถึง LINE ได้ จึงต้องรอ/หยุด workerก่อนเปลี่ยนกลุ่มจริง
- Worker จำกัดบริษัท/mode/environment ตาม runtime และตรวจ enabled/group/config/lease อีกครั้งก่อนส่งทันที แต่ไม่สามารถยกเลิก HTTP ที่ส่งออกไปก่อนการเปลี่ยน config แล้วได้
- บอตถูกถอดจากกลุ่ม (verified leave) จะปิด setting และลบ candidate กลุ่มนั้น
- การรับ webhook ซ้ำใช้ unique webhookEventId ป้องกันผลซ้ำ raw body ถูกตรวจ signature ก่อน parse และจำกัดขนาด 1 MB

## ข้อจำกัดและ checklist ก่อน production

- ยังไม่มี OA จึงยังไม่ทดสอบ Verify/push/การเปิด URI ใน LINE in-app browser จริง
- ยังต้องเลือก hosting ของ worker, ตั้ง monitor และทดสอบ database concurrency บน PostgreSQL จริง
- ตัวเลือกกลุ่มแสดง groupId ไม่เรียก API ดึงชื่อกลุ่มอัตโนมัติ (ไม่มี external call ระหว่าง setup)
- หาก worker crash หลัง LINE รับแต่ก่อนเขียน accepted จะ retry ด้วย key เดิม ต้องดูผล accepted-request-id ตาม API
- ทดสอบ signature ผิด/ขาด, event ซ้ำ, กลุ่มที่ไม่อนุมัติ, config ไม่ครบ, key คงเดิม, แอดมินสองคนยืนยันพร้อมกัน และ recovery ก่อนเปิดจริง
- เก็บ audit/log เฉพาะรหัสผิดพลาด ไม่เก็บ token, secret, raw upstream response หรือบัญชีเต็ม

เอกสารอ้างอิง: [Group chats](https://developers.line.biz/en/docs/messaging-api/group-chats/), [Webhook signature](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/), [Retry keys](https://developers.line.biz/en/docs/messaging-api/retrying-api-request/)
