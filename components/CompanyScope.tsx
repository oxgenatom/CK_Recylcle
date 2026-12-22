"use client";
import { useEffect,useState } from "react";
import { usePathname } from "next/navigation";
import styles from "./CompanyScope.module.css";
type Choice={id:string;name:string;tenant_name:string};
export default function CompanyScope({children,companyId,choices,authenticated}:{children:React.ReactNode;companyId:string|null;choices:Choice[];authenticated:boolean}) {
  const [error,setError]=useState(""),[busy,setBusy]=useState(false);
  const [available,setAvailable]=useState(choices);
  const pathname=usePathname();
  useEffect(()=>{setAvailable(choices);},[choices]);
  useEffect(()=>{
    const refresh=()=>{fetch('/api/tenancy',{cache:'no-store'}).then(async response=>{if(response.ok){const state=await response.json();setAvailable(state.companies);}}).catch(()=>{});};
    window.addEventListener('ck:companies-changed',refresh);
    return ()=>window.removeEventListener('ck:companies-changed',refresh);
  },[]);
  const show=authenticated&&!["/login","/register","/forgot-password","/reset-password"].includes(pathname);
  const management=pathname.startsWith('/companies')||pathname.startsWith('/account');
  async function change(company:string) {
    if(company===companyId) return;
    if(!confirm("เปลี่ยนบริษัทและเปิดหน้าใหม่? ข้อมูลที่ยังไม่บันทึกในหน้านี้จะหายไป")) return;
    setBusy(true);setError("");
    try {
      const response=await fetch('/api/tenancy',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'switch',companyId:company})});
      const result=await response.json();if(!response.ok) throw Error(result.error);
      window.location.assign('/');
    } catch(e) { setError(e instanceof Error?e.message:'เปลี่ยนบริษัทไม่สำเร็จ');setBusy(false); }
  }
  return <>
    {show&&<section className={styles.bar} aria-label="พื้นที่ทำงานบริษัท">
      <label>บริษัท <select aria-label="บริษัทที่กำลังใช้งาน" value={companyId||''} disabled={busy} onChange={e=>change(e.target.value)}>
        {!companyId&&<option value="">เลือกบริษัท</option>}
        {available.map(c=><option key={c.id} value={c.id}>{c.tenant_name} / {c.name}</option>)}
      </select></label>
      <a href="/companies">บริษัทและสมาชิก</a>
      {error&&<span role="alert">{error}</span>}
    </section>}
    {authenticated&&!companyId&&!management&&show?<main className={styles.notice}><h1>เลือกบริษัทเพื่อเริ่มใช้งาน</h1><p>สิทธิ์บริษัทเดิมอาจถูกเพิกถอน คุณสามารถเลือกบริษัทด้านบนหรือจัดการ Tenant ของคุณได้</p><a href="/companies">จัดการบริษัทและคำเชิญ</a></main>:children}
  </>;
}
