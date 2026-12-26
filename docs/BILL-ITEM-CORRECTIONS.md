# แก้รายการสินค้าในบิลที่ส่งแล้ว

เจ้าของคำขอจ่ายที่มีสิทธิ์ editor/admin เปิดคำขอจ่ายสถานะ **ส่งกลับแก้ไข** แล้วเลือก **แก้รายการสินค้า จำนวน และราคา** เปลี่ยนสินค้า/หน่วยจากรายการที่เซิร์ฟเวอร์รู้จัก เพิ่มหรือลบรายการ กรอกเหตุผล และบันทึกร่าง จากนั้นตรวจยอดก่อน–หลังแล้วกด **ส่งแก้บิลเดิมและส่งคำขอจ่าย**

ร่างยังไม่เปลี่ยนยอดบิลหรือยอดคำขอจ่าย เมื่อส่ง ระบบใช้ `PUT /purchases/{flow_id}` กับเอกสารเดิม คงเลขเอกสาร เลขอ้างอิง ผู้จำหน่าย วันที่ ภาษี ส่วนลด และหมายเหตุเดิม อ่านกลับเพื่อตรวจรายการและยอด แล้วบันทึกบิล รายงาน และยอดคำขอจ่ายใน transaction เดียว ก่อนส่งคำขอจ่ายเข้าคิวด้วยยอดใหม่ การแก้ข้อมูลบัญชีเดิมยังทำงานได้ตามเดิม

แก้ได้เฉพาะบิลที่ยังใช้งานและ FlowAccount อยู่สถานะ **รออนุมัติ** บิลที่จ่ายแล้ว ยกเลิก ลบ มีภาษี/ส่วนลดแยกรายการที่ไม่รองรับ หรือไม่ตรงกับต้นทางจะไม่ถูกเขียน ไม่รีเซ็ตสถานะใน FlowAccount ให้อัตโนมัติ อ้างอิง [FlowAccount API](https://github.com/flowaccount/flowaccount-openapi-sdk/blob/master/flowaccount-python-client/docs/ReceivingInventoryApi.md) และ [เงื่อนไขแก้เอกสารซื้อ](https://flowaccount.com/help-center/category/use-case/edit-document-flowaccount)

`GET/POST/DELETE /api/payments/{id}/bill-items` อ่าน บันทึกร่าง และยกเลิกร่าง โดยใช้ session, company/environment, สิทธิ์เจ้าของคำขอ, Origin, schema และ version ฝั่งเซิร์ฟเวอร์ สินค้าและยอดมาจาก server snapshot/catalog ไม่รับ metadata หรือยอดรวมจาก browser การตรวจสถานะที่เพิ่มเฉพาะ version ก่อนเริ่มร่างสามารถยืนยันใหม่ผ่าน sourceVersion ที่ผู้ใช้กำลังตรวจทานได้

เก็บร่าง lease และ before/after checkpoint ใน `payment_requests.source_snapshot.billCorrection` ไม่ต้องเพิ่ม migration เมื่อผลไม่ชัดเจนจะคงยอดเดิม ล็อกการแก้และยกเลิก และให้ส่งซ้ำเพื่อตรวจเอกสารเดิม ถ้าปลายทางตรง after checkpoint จะบันทึกผลโดยไม่ PUT ซ้ำ ถ้ายังตรง before checkpoint จึงลอง PUT ใหม่ได้ หากตรงกับทั้งสองแบบไม่ได้จะไม่เขียนทับ การเปลี่ยนการเชื่อมต่อและการ refresh สถานะต้นทางถูกกันระหว่างรอผลที่ยังไม่แน่นอน มีประวัติเหตุผล รายการก่อน–หลัง และยอดใน payment/audit events

การทดสอบใช้ข้อมูลสังเคราะห์: API transport จำลอง (รวม timeout/readback/conflict/paid/VAT), PostgreSQL ผ่าน PGlite socket สำหรับ transaction/retry/idempotency/สิทธิ์และการแจ้งยอดใหม่, และ Playwright บนมือถือ/แท็บเล็ตสำหรับการแก้รายการและบิลที่พิมพ์ออกมา ไม่มีการแก้บิล FlowAccount จริงระหว่างการตรวจ release
