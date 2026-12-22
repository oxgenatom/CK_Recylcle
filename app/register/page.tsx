"use client";
import { useState } from "react";
import { signIn } from "next-auth/react";
export default function Register() {
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  return <main style={{maxWidth:560,margin:'40px auto',padding:24}}>
    <h1>เริ่มใช้งาน CK</h1><p>สร้าง Tenant และบริษัทแรกของคุณ จากนั้นเพิ่มบริษัทและเชิญทีมงานได้</p>
    <form onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');const form=new FormData(e.currentTarget);
      const username=String(form.get('username')),password=String(form.get('password'));
      try {
        const body=Object.fromEntries(form);if(!body.email) delete body.email;
        const response=await fetch('/api/tenancy',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,action:'register'})});
        const result=await response.json();if(!response.ok) throw Error(result.error);
        const login=await signIn('password',{username,password,redirect:false});
        window.location.assign(login?.ok?'/companies':'/login');
      } catch(e) {setError(e instanceof Error?e.message:'สมัครไม่สำเร็จ');setBusy(false);}
    }}>
      <label>ชื่อ Tenant / กลุ่มบริษัท<input name="tenantName" maxLength={200} required /></label>
      <label>ชื่อบริษัทแรก<input name="companyName" maxLength={200} required /></label>
      <label>ชื่อผู้สมัคร<input name="displayName" autoComplete="name" maxLength={100} required /></label>
      <label>ชื่อผู้ใช้ (a-z, 0-9, จุด หรือขีด)<input name="username" autoComplete="username" pattern={"[a-z0-9._\\-]{3,40}"} required /></label>
      <label>อีเมลสำหรับกู้คืนบัญชี (ไม่บังคับ)<input name="email" type="email" autoComplete="email" maxLength={255} /></label>
      <p>ใช้อีเมลที่คุณเข้าถึงได้ เพื่อรับลิงก์ตั้งรหัสผ่านใหม่เมื่อคุณลืมรหัสผ่าน</p>
      <label>รหัสผ่านอย่างน้อย 12 ตัวอักษร<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required /></label>
      <button disabled={busy}>{busy?'กำลังสร้างบัญชี':'สมัครและสร้างบริษัท'}</button>
    </form><p role="alert">{error}</p><p><a href="/login">มีบัญชีแล้ว เข้าสู่ระบบ</a></p>
  </main>;
}
