# ข้อมูลบัญชีเฉพาะบิล FlowAccount

เผยแพร่ที่ https://ck-recycle.vercel.app แล้วเมื่อ 22 ธันวาคม 2569

เมื่อแก้ข้อมูลบัญชีของรายการจ่ายที่ผูกบิลและถูกส่งกลับ แล้วกดส่งคำขอใหม่ ระบบจะอัปเดตชื่อบัญชี ธนาคาร และเลขบัญชีในหมายเหตุของบิล FlowAccount นั้น และอ่านกลับมายืนยันก่อนเปลี่ยนรายการจ่ายเป็นรอโอน

ขอบเขตที่ผู้ใช้ยืนยันคือเฉพาะบิล ไม่เปลี่ยนบัญชีหลักหรือสมุดรายชื่อผู้จำหน่าย เก็บหมายเหตุเดิมและแทนที่เฉพาะ block ข้อมูลบัญชีของ CK สำหรับบิลนั้น บิลใน FlowAccount ต้องอยู่สถานะรออนุมัติและตรงกับข้อมูลต้นทาง หากผลเขียนไม่แน่นอน ระบบปิดการแก้ข้อมูลชั่วคราวและให้กดส่งคำขออีกครั้งเพื่อตรวจผล

- Deployment: `dpl_DUGjL2uhfBav1DxS4nMebzKeVEoh`
- Source production เดิม: `dpl_7GWC5LPZxdyPKnjJQNWznXRjMW2u`
- Release: `D:/work/ck-flow-bill-bank-sync-20261222/release`
- หลักฐาน: `D:/work/ck-flow-bill-bank-sync-20261222/release-manifest.json`

ผ่าน service/tenancy 35 tests, browser tests 6 กรณีบนมือถือและแท็บเล็ต และ production build ตรวจ source hashes หลังเผยแพร่ครบ 285 ไฟล์ รวม API ที่ต้องล็อกอินและ CSS ของปุ่มลบฉบับร่าง

ข้อจำกัดการทดสอบ ณ เวลา release: ยังไม่พบการเชื่อมต่อ Sandbox ที่ใช้ทดสอบได้ จึงทดสอบการเขียนด้วย mocked HTTP ตาม schema ปัจจุบัน และตรวจรูปแบบข้อมูลบิลจริงแบบอ่านอย่างเดียว ไม่ได้ทดลอง PUT กับบิลจริง ไม่มีการโอนเงินหรือส่งข้อความทดสอบ ไม่มี migration หรือเปลี่ยน environment/worker ในงานนี้

ผลตรวจเพิ่มเติมวันที่ 22 ธันวาคม 2569: พบ credentials เดิมและขอ Sandbox token สำเร็จแล้ว แต่ API ข้อมูลตอบ 504 ก่อนสร้างบิล จึงยังไม่ผ่านการทดสอบเขียนจริง ดู [SANDBOX-BANK-NOTE-VERIFICATION.md](SANDBOX-BANK-NOTE-VERIFICATION.md)

API เป็น PUT แบบเต็มโดยไม่มี conditional update ที่ระบุไว้ จึงตรวจค่าก่อนและหลังเขียน แต่ไม่อ้างว่าเป็น atomic transaction ระหว่าง CK กับ FlowAccount หรือป้องกันการแก้บิลพร้อมกันจากนอก CK ได้ทั้งหมด

อ้างอิง endpoint/schema: https://developers.flowaccount.com/swagger.yml และ https://developers.flowaccount.com/announcements/February-02-2026
