# ตั้งค่า FlowAccount จากหน้าบัญชี

เพิ่มแท็บ **ตั้งค่า FlowAccount** ใน `/account` สำหรับผู้ดูแลบริษัทที่เปลี่ยนรหัสผ่านครั้งแรกเรียบร้อยแล้ว ลูกค้ากรอก Client ID และ Client Secret ของตนเอง เลือก Sandbox หรือ Production และบันทึกแยกตามบริษัทที่กำลังเปิดอยู่ได้

API `GET /api/settings/flowaccount` คืนเฉพาะชื่อบริษัท สภาพแวดล้อมที่เซิร์ฟเวอร์ใช้งาน แหล่งการตั้งค่า สิทธิ์ส่งเอกสาร และเวลาบันทึก ไม่อ่านหรือคืน ciphertext, Client ID, Client Secret หรือ token ให้ browser

`PUT /api/settings/flowaccount` ตรวจ session, role, Origin, JSON, ขนาด body และ `x-ck-company` บริษัทมาจาก actor ฝั่งเซิร์ฟเวอร์ ปฏิเสธ body ที่ส่ง companyId มาเอง ใช้ `saveCompanyFlow` เดิมเพื่อเข้ารหัส AES-256-GCM ตรวจสิทธิ์ซ้ำใน transaction และรักษากฎเรื่องงานส่งค้าง การล้าง catalog และการตรวจทานใหม่

การเลือก Sandbox หรือ Production แล้วกดบันทึกจะทดสอบขอ access token และเปลี่ยนการเชื่อมต่อจริงเฉพาะบริษัทที่เปิดอยู่ เก็บ environment ใน `companies.flow_environment` (migration 021) และคีย์ที่เข้ารหัสใน `company_flow_connections` เดิม เว้น Client ID และ Client Secret ว่างทั้งสองช่องเพื่อใช้คีย์เดิมของ environment ที่เลือกได้ หากไม่มีคีย์หรือขอ token ไม่ผ่าน การบันทึกจะ rollback และคงการเชื่อมต่อเดิม

`loadCompanyFlowScope` อ่านเฉพาะ metadata เพื่อให้ catalog, เอกสาร, รายงาน, การจ่ายเงิน, LINE และ worker ใช้ environment ของบริษัทเดียวกัน ส่วน `loadCompanyFlowEnvironment` อ่าน credentials เฉพาะชุดที่เลือก ไม่มีการแก้ `process.env` หรือ cache การเลือกข้าม request บริษัทที่ยังไม่บันทึกตัวเลือกใช้ค่า deployment เดิม จึงไม่เปลี่ยนการเชื่อมต่อของบริษัทเก่าเมื่อ deploy ต้องใช้ `CK_MULTI_TENANT_ENABLED=true` และ `CK_INTEGRATION_ENCRYPTION_KEY` เดิมที่ตรงกันบนเว็บและ worker

ถ้าสภาพแวดล้อมใหม่ยังไม่มีการเชื่อมต่อ LINE การบันทึกจะนำช่องทาง LINE และกลุ่มที่บริษัทเดียวกันเคยอนุมัติมาใช้ต่อ โดยถอดรหัสและเข้ารหัสใหม่ให้ตรงกับ environment ใหม่ ไม่ใช้ credentials ของบริษัทอื่นและไม่เขียนทับค่าที่ตั้งไว้แล้ว ไม่คัดลอกงานส่ง ประวัติ หรือเวลาส่งสรุปอัตโนมัติ เมนู LINE รองรับทั้งชื่อคำสั่งเดิมและ “สรุปยอดรายวัน” / “รายการที่ต้องโอน” ตาม rich menu

เว็บและ worker ต้องรองรับ migration 021 ก่อนเปิดฟีเจอร์ และตั้ง `FLOW_SANDBOX_WRITE_APPROVED=true` ครั้งเดียวเพื่อให้ permission รายบริษัทเปิดการส่ง Sandbox ได้ Production ยังคงใช้ gate ระดับเซิร์ฟเวอร์เดิม การปิด permission รายบริษัทมีผลกับ `submissionEnabled` ทุก request ระบบบล็อกการเปลี่ยนเมื่อมีงานส่งที่กำลังทำงาน/ยังไม่ทราบผลหรือมีงานอัปโหลดสลิปกำลังส่ง และบล็อกงานส่งที่ยังเข้าคิวเมื่อเปลี่ยนการเชื่อมต่อ การเปลี่ยนคีย์ล้างเฉพาะ catalog ของบริษัท/environment นั้น การสลับ environment โดยใช้คีย์เดิมไม่ล้างข้อมูลของอีก environment

อ้างอิงการขอ token: [FlowAccount Client Credentials](https://developers.flowaccount.com/tutorial/connect/client-credentials-flow/) ใช้ Client ID, Client Secret, `grant_type=client_credentials`, `scope=flowaccount-api` โดย transport เดิมจัดการ token ให้

## การตรวจสอบ

- `npm run build` และ `npm run typecheck`
- `npm test`: 104 ผ่านบนซอร์ส production ล่าสุด รวมการแยกบริษัท การเข้ารหัส และ metadata ที่ไม่มี credentials
- `npx playwright test --config playwright.flowaccount.config.ts`: 2 ผ่าน บน Edge ที่ขนาดมือถือและเดสก์ท็อป ตรวจบันทึก โหลดใหม่ แยก environment/บริษัท ป้องกัน CSRF ปฏิเสธ companyId ใน body และสิทธิ์ viewer
- ภาพหน้าจอจากข้อมูลจำลอง: `.local/flowaccount-settings-mobile.png` และ `.local/flowaccount-settings-desktop.png`

ทดสอบด้วยข้อมูลสังเคราะห์และฐานข้อมูล local เท่านั้น ไม่มีการใช้ credentials ในภาพแนบหรือสร้างเอกสาร FlowAccount จริง

## สถานะส่งมอบ

สำเนาพัฒนาเริ่มต้น: `D:/work/ck-flowaccount-settings-20261217` จาก source snapshot `D:/work/ck-discount-20261215` รักษาต้นฉบับและงานค้างเดิมไว้

แก้ Vercel HTTP 403 โดยให้ Vercel CLI ต่ออายุ access token เดิมที่หมดอายุสำเร็จแล้ว ดึงซอร์ส active deployment `dpl_AUTZsgvxb7T8DeHFVh8m7tvWrhmS` และรวมเฉพาะ patch ของฟีเจอร์นี้ใน `D:/work/ck-flow-release-20261217/release` ก่อน build และ deploy โดยตรวจ active deployment ซ้ำก่อนสร้างรุ่นและก่อน promote รายละเอียดผล deploy เก็บที่ `D:/work/ck-flow-release-20261217/manifest.json` และผล smoke check คู่กัน
