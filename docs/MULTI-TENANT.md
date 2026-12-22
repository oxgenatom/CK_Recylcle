# CK: Tenant หลายบริษัท

งานนี้เพิ่มระบบให้ **CK Recycle** โดยต่อยอด PostgreSQL และระบบสมาชิกเดิม

## ขอบเขตที่ทำ

- สมัครที่ `/register` เพื่อสร้างบัญชีผู้ใช้, Tenant, บริษัทแรก และสิทธิ์ Owner/Admin ภายใน transaction เดียว
- ใช้ชื่อผู้ใช้และรหัสผ่านเดียวเข้าหลาย Tenant/บริษัทได้ ชื่อผู้ใช้ยังต้องไม่ซ้ำทั้งระบบ
- เลือกบริษัทจากแถบด้านบน จัดการบริษัทและสมาชิกที่ `/companies`
- สิทธิ์ Tenant: `owner`, `admin`, `member` แยกจากสิทธิ์บริษัท: `viewer`, `editor`, `sender`, `admin`
- คงสิทธิ์ตรวจทาน/อนุมัติเดิมของ CK ไว้ `viewer` ไม่ได้รับสิทธิ์ตรวจทาน อนุมัติ หรือแก้ข้อมูล
- เชิญด้วยชื่อผู้ใช้และลิงก์อายุ 7 วัน เก็บเฉพาะ token hash; ตรวจชื่อผู้ใช้ สถานะผู้เชิญ และสิทธิ์ปัจจุบันตอนรับคำเชิญ
- ระงับสมาชิก Tenant แล้วเข้าบริษัทใน Tenant นั้นไม่ได้ โดยไม่ลบบัญชีหรือสมาชิกภาพใน Tenant อื่น
- การเปลี่ยน Owner ล็อกแถว Tenant และต้องมี Owner ที่ active เหลืออย่างน้อยหนึ่งคน
- การเชื่อมต่อ FlowAccount และค่าลับแยกรายบริษัท โดยเข้ารหัส AES-256-GCM ผูกกับบริษัทและ environment

บทบาทบริษัทเป็นชุดสิทธิ์ที่ CK รองรับอยู่ ไม่ได้เพิ่มระบบสร้างชื่อบทบาทหรือ permission ตามอำเภอใจ ส่วนการอนุมัติเอกสารยังใช้ขั้นตอนและสิทธิ์เดิมของ CK

## ความสัมพันธ์

```mermaid
erDiagram
    PROFILES ||--o| PASSWORD_ACCOUNTS : authenticates
    PROFILES ||--o{ TENANT_MEMBERSHIPS : joins
    TENANTS ||--o{ TENANT_MEMBERSHIPS : contains
    TENANTS ||--o{ COMPANIES : owns
    TENANT_MEMBERSHIPS ||--o{ MEMBERSHIPS : joins
    COMPANIES ||--o{ MEMBERSHIPS : contains
    COMPANIES ||--o{ RECEIVING_DOCUMENTS : isolates
    COMPANIES ||--o{ COMPANY_FLOW_CONNECTIONS : configures
    COMPANIES ||--o{ TENANT_INVITATIONS : invites
    TENANTS ||--o{ TENANT_AUDIT_EVENTS : records
```

| ตาราง | การใช้งาน |
| --- | --- |
| `profiles` | ตัวตนกลาง เพิ่มสถานะผู้ใช้และอีเมลที่ไม่บังคับ |
| `password_accounts` | รหัสผ่าน scrypt, username, session version; `company_id` เดิมเป็นบริษัทเริ่มต้น ไม่ใช่ข้อจำกัดสมาชิกภาพอีกต่อไป |
| `tenants` | กลุ่มบริษัท สถานะ และเพดานจำนวนบริษัทที่กำหนดได้ |
| `tenant_memberships` | สมาชิก/บทบาท/สถานะระดับ Tenant |
| `companies` | บริษัทเดิมและใหม่ เพิ่ม `tenant_id`, `code`, สถานะ |
| `memberships` | ตารางสมาชิกบริษัทเดิม เพิ่ม Tenant FK และบทบาท viewer |
| `active_company_memberships` | View รวมสถานะบริษัท, Tenant, ผู้ใช้ และสมาชิก เพื่อใช้ตรวจสิทธิ์ทั้ง request และ transaction |
| `tenant_invitations` | คำเชิญแยกบริษัท หมดอายุ ใช้ครั้งเดียว และเพิกถอนได้ |
| `tenant_audit_events` | ประวัติการสร้างบริษัท แก้สมาชิก คำเชิญ และการเชื่อมต่อ |
| `signup_limits` | จำกัดจำนวนสมัครต่อช่วงเวลาโดยไม่เก็บ IP ตรง ๆ |
| `company_flow_connections` | การเชื่อมต่อ FlowAccount ที่เข้ารหัส แยกบริษัท/environment |

ข้อมูลใบรับสินค้า รายการจ่าย ไฟล์แนบ catalog และคิวเดิมยังใช้ `company_id` เดิม ไม่ย้ายข้อมูล และไม่เปลี่ยน ID ของบริษัทหรือเอกสาร

## การเลือกบริษัทและแท็บเก่า

Cookie `ck-company` เป็นค่าเริ่มต้นสำหรับการเปิดหน้าใหม่ และถูกตรวจสมาชิกภาพอีกครั้งเสมอ ค่า cookie หรือ `x-ck-company` จากผู้เรียกไม่ได้ถือเป็นสิทธิ์เข้าถึงข้อมูล

หน้าเว็บแนบ `x-ck-company` ของบริษัทที่หน้าเว็บนั้นแสดงไปกับ API request จึงไม่ย้ายคำขอบันทึกจากแท็บเก่าไปลงบริษัทที่เพิ่งเลือกในอีกแท็บ การเปลี่ยนบริษัทเปิดหน้าใหม่และให้ยืนยันข้อมูลที่ยังไม่บันทึกก่อน

API ที่แก้ข้อมูลต้องมี Origin/JSON ที่ถูกต้องและ header บริษัท ยกเว้นขั้นตอนที่ยังไม่มีบริษัท เช่น สมัครสมาชิก หรือจัดการ Tenant ซึ่งตรวจตัวตนและขอบเขตของตนเองต่างหาก การเพิกถอนสิทธิ์ถูกตรวจใหม่ใน request และ transaction ของงานสำคัญ

บัญชีที่มีหลายบริษัทจะไม่ถูกผู้ดูแลบริษัทหนึ่งรีเซ็ตรหัสผ่านเพื่อยึดสิทธิ์ในบริษัทอื่น ผู้ใช้ต้องเปลี่ยนรหัสผ่านของตนเอง หรือใช้กระบวนการกู้บัญชีที่ตรวจตัวตนต่างหาก

## การเชื่อมต่อภายนอก

- เฉพาะบริษัทเดิมที่กำหนดใน `APP_COMPANY_ID` เท่านั้นที่ใช้ FlowAccount credentials จาก environment เดิมได้
- บริษัทใหม่ในโหมด live ต้องมีการเชื่อมต่อของตนเอง ไม่มี fallback ไปบัญชี CK เดิม และไม่แทนข้อมูลจริงด้วย mock
- การตั้งค่าไม่ได้เรียกหรือสร้างเอกสารใน FlowAccount; การส่งยังต้องผ่าน approval ของเซิร์ฟเวอร์และขั้นตอนเอกสารเดิม
- ตั้งค่า `CK_INTEGRATION_ENCRYPTION_KEY` เป็น Base64 ของคีย์สุ่ม 32 ไบต์ ฝั่งเซิร์ฟเวอร์เท่านั้น ต้องเก็บสำรองคู่กับฐานข้อมูล
- การแก้การเชื่อมต่อจะล้าง catalog เฉพาะบริษัท/environment นั้น และให้ร่างที่อนุมัติหรือรอตรวจทานกลับมาตรวจใหม่ งานส่งที่ยังไม่เริ่มจะถูกบล็อก
- หากมีงานกำลังส่งหรือยังไม่ทราบผล จะไม่ยอมเปลี่ยนการเชื่อมต่อจนกว่าจะตรวจสอบผล เพื่อไม่ให้ไปตรวจเอกสารคนละบัญชี
- transport/token cache และ rate budget แยกตามบริษัท/credentials; connection key สำหรับอ่านสถานะใช้ credentials ของบริษัทนั้น
- LINE ไม่ดึง access token/channel secret ของ CK เดิมไปใช้กับบริษัทใหม่ ค่า LINE ที่เก็บในฐานข้อมูลยังแยกบริษัท/environment ตามระบบเดิม
- Webhook LINE สำหรับบริษัทใหม่ใช้ `?company=<company-id>` และตรวจ signature ด้วย secret ของบริษัทนั้น URL ที่ไม่ระบุบริษัทยังคงเป็นบริษัทเดิม
- Worker ตรวจเป้าหมายฐานข้อมูลเดิมก่อนเริ่ม และเลือกงานจากบริษัท/Tenant ที่ active คิวส่งใช้ session version ของตัวตนกลาง แม้บริษัทปลายทางจะไม่ใช่บริษัทเริ่มต้นของบัญชี
- ชื่อผู้สั่งซื้อและหัวใบพิมพ์ของบริษัทใหม่มาจากผู้ใช้/บริษัทนั้น ส่วนค่าเริ่มต้นของ CK เดิมยังคงเดิม

Worker, encryption key และ approvals ของบริการภายนอกต้องตั้งค่าบน environment ที่ใช้งานจริง งานนี้ไม่ได้ส่งข้อความ LINE หรือเอกสาร FlowAccount จริงระหว่างทดสอบ

## Migration และเปิดใช้

1. สำรอง PostgreSQL และ configuration ที่จำเป็นก่อน ใช้ staging ที่แยกจาก production สำหรับตรวจครั้งแรก
2. ใช้ schema migration `017_multi_tenant.sql` ผ่าน migration runner เดิมซึ่งมี transaction/advisory lock และ ledger ป้องกันรันซ้ำ
3. Migration แยกบริษัทเก่าแต่ละแห่งเป็น Tenant ของตนเองเพื่อรักษาขอบเขตข้อมูลเดิม ไม่จับรวมด้วยชื่อบริษัทหรือชื่อผู้ใช้
4. สมาชิก admin ที่ active ของบริษัทเก่าจะได้เป็น Owner ของ Tenant นั้น ตรวจรายชื่อก่อนเปิดใช้จริง
5. Local/CLI provisioning เดิมยังทำงานได้: บริษัทที่ไม่ได้ระบุ Tenant จะได้ Tenant ของตนเอง และ admin คนแรกจะเป็น Owner เพียงครั้งแรก
6. ตรวจด้วยคำสั่ง read-only:

   ```powershell
   npm run check:tenancy
   ```

   คำสั่งนี้ไม่เปิดเผย credentials และจะหยุดหาก Tenant ที่มีสมาชิกไม่มี Owner ที่ active ต้องให้ผู้ดูแลแก้ข้อมูลเจ้าของก่อนเปิด feature
7. ตั้งค่า server environment:

   ```text
   CK_MULTI_TENANT_ENABLED=true
   CK_SELF_SIGNUP_ENABLED=true
   CK_INTEGRATION_ENCRYPTION_KEY=<Base64 32-byte random key>
   ```

   การปิดรับสมัครทำได้โดยตั้ง `CK_SELF_SIGNUP_ENABLED=false` โดยไม่ปิดบริษัทที่มีอยู่ `CK_SIGNUP_RATE_LIMIT` เป็นจำนวนสมัครต่อชั่วโมงต่อ rate key ค่าเริ่มต้น 5
8. ตรวจการสมัคร บริษัท สมาชิก การรับ/ยกเลิกคำเชิญ และการเข้าถึงใบรับสินค้าหรือรายการจ่ายข้ามบริษัทบน staging ก่อน

`npm run db:migrate` เดิมกำหนด target staging ที่ยืนยันไว้ใน `CK_DB_ENVIRONMENT`, `CK_STAGING_DB_HOST`, `CK_STAGING_DB_NAME` จึงไม่ควรข้าม guard เพื่อรันบนฐานอื่น การปล่อย production ต้องใช้ขั้นตอน release เดิมใน AGENTS.md และตรวจ source ของ deployment ที่ active อีกครั้ง ไม่ใช้ release snapshot เก่า

## ทดสอบ

```powershell
npm run typecheck
npm run test:tenancy
npm run test:tenancy:e2e
npm run build
```

- Unit/service ใช้ PGlite ในหน่วยความจำและข้อมูลสังเคราะห์ ตรวจ FK, สิทธิ์, การเพิกถอน, คำเชิญ, Owner, ร่างเอกสาร, การผูก session ของคิว และการแยกการเชื่อมต่อ
- การทดสอบ transport ใช้ fetch จำลอง ไม่ใช้ credentials หรือข้อมูลจริง
- Browser suite สร้าง production build และเปิด CK server พร้อม PostgreSQL จำลองแยก ใช้พอร์ตแอป 3035 / DB 54342 โดยค่าเริ่มต้น ทดสอบมือถือและแท็บเล็ต เพื่อไม่ให้ dev auto reload กระทบการตรวจแท็บเก่า
- ใช้ `CK_BROWSER_CHANNEL=msedge` ได้หากเครื่องมี Edge แต่ไม่มี Chromium ของ Playwright
- ทดสอบ migration runner ซ้ำด้วย `npm run test:migrations` เพื่อยืนยันว่า migration 017 และ CLI provisioning เดิมยังทำงาน
- ต้องตรวจ concurrency และ deployment บน Railway staging PostgreSQL ก่อนรับรอง production; PGlite ไม่ใช่หลักฐานการล็อกพร้อมกันบนบริการจริง

ผลตรวจในเครื่องวันที่ 11 ธันวาคม 2026: unit/service 92 รายการผ่าน, browser บน Edge ทั้งมือถือและแท็บเล็ต 4 รายการผ่าน, production build และ TypeScript ผ่าน และ migration runner รันซ้ำแล้วไม่เปลี่ยนข้อมูลเพิ่ม การตรวจทั้งหมดใช้ข้อมูลสังเคราะห์ ไม่มีการ migrate หรือ deploy production

## Rollback

Feature flag ปิดได้โดยไม่ลบตารางหรือย้ายข้อมูล แต่หลังมีการเปลี่ยนสิทธิ์ Tenant แล้ว ต้องตรวจและกระทบยอดสมาชิกภาพกับระบบ single-company เดิมก่อน rollback เพื่อไม่ให้สิทธิ์เก่าที่เคยถูกระงับกลับมาใช้งานได้ หยุดการเปลี่ยนสมาชิกระหว่างการย้อนรุ่นและใช้ backup/configuration ที่เข้าคู่กัน

บริษัทใหม่และสมาชิกภาพใหม่ไม่ถูกลบเมื่อปิด flag แต่ระบบเดิมจะเปิดเฉพาะบริษัทใน `APP_COMPANY_ID` งานนี้ไม่ได้รัน migration หรือ deploy บน production
