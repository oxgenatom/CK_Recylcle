# Sandbox bank-note verification — blocked by upstream data API

22 ธันวาคม 2569: พบ Client Credentials เดิมที่ใช้งานขอ token Sandbox ได้จริงจากไฟล์ตั้งค่าโปรเจกต์ และเตรียมการเชื่อมต่อของ test harness โดยไม่เปลี่ยน environment ของเว็บ production

API `/company/info`, `/contacts`, `/product-masters` และ `/purchases` ตอบ HTTP 504 หลังประมาณ 29 วินาที แม้ pageSize=1 ชุดทดสอบเต็มหยุดที่การอ่าน catalog จึงยังไม่ได้สร้างหรือเขียนบิลทดสอบ และไม่อ้างว่าการทดสอบเขียนจริงผ่าน

ชุดทดสอบห้ากรณีและหลักฐานอยู่ที่ [รายงานผล](D:/work/ck-sandbox-bank-note-verification-20261222/REPORT.md) ต้องให้ FlowAccount ตรวจปัญหา Sandbox data API ก่อนรันทดสอบต่อ
