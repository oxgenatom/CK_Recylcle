"use client";
import { useEffect,useState } from "react";
import styles from "./page.module.css";
type Tenant={id:string;name:string;role:string};
type Company={id:string;tenant_id:string;name:string;code:string;status?:string};
type Member={tenant_id:string;identity:string;username:string|null;display_name:string|null;role:string;status:string};
type CompanyMember={tenant_id:string;company_id:string;identity:string;username:string|null;display_name:string|null;role:string;active:boolean};
type Invitation={id:string;tenant_id:string;company_id:string;username:string;company_role:string;expires_at:string};
type State={identity:string;selectedCompany:string|null;tenants:Tenant[];companies:Company[];managedCompanies:Company[];members:Member[];companyMembers:CompanyMember[];invitations:Invitation[]};
const roles=[['viewer','ดูข้อมูล'],['editor','กรอกและแก้ร่าง'],['sender','ส่งเอกสาร'],['admin','ผู้ดูแลบริษัท']];
async function api(body?:unknown) {
  const response=await fetch('/api/tenancy',{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,cache:'no-store'});
  const value=await response.json();
  if(response.status===401) {window.location.assign('/login?returnTo='+encodeURIComponent(location.pathname+location.search));throw Error('กรุณาเข้าสู่ระบบ');}
  if(!response.ok)throw Error(value.error); return value;
}
export default function Companies() {
  const [state,setState]=useState<State|null>(null),[tenant,setTenant]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[invite,setInvite]=useState(''),[link,setLink]=useState('');
  async function load() {const value=await api();setState(value);setTenant(current=>value.tenants.some((t:Tenant)=>t.id===current)?current:(value.tenants[0]?.id||''));window.dispatchEvent(new Event('ck:companies-changed'));}
  useEffect(()=>{const token=new URLSearchParams(location.search).get('invite');if(token&&/^[a-f0-9]{64}$/.test(token))setInvite(token);load().catch(e=>setError(e.message));},[]);
  async function run(body:unknown,success:string) {setBusy(true);setError('');setMessage('');try {const result=await api(body);await load();setMessage(success);return result;}catch(e){setError(e instanceof Error?e.message:'ไม่สำเร็จ');return null;}finally{setBusy(false);}}
  if(!state)return <main className={styles.page}><h1>บริษัทและสมาชิก</h1><p role="alert">{error||'กำลังโหลด'}</p><a href="/login">เข้าสู่ระบบ</a></main>;
  const current=state.tenants.find(t=>t.id===tenant),canCreate=current&&['owner','admin'].includes(current.role);
  const companies=state.managedCompanies.filter(c=>c.tenant_id===tenant);
  const members=state.members.filter(m=>m.tenant_id===tenant);
  const companyName=(id:string)=>state.managedCompanies.find(c=>c.id===id)?.name||id;
  const formData=(form:HTMLFormElement)=>Object.fromEntries(new FormData(form));
  return <main className={styles.page}>
    <header><div><p className={styles.eyebrow}>CK • WORKSPACE</p><h1>บริษัทและสมาชิก</h1><p>จัดการบริษัท ทีมงาน และสิทธิ์ใน Tenant ของคุณ</p></div><a href="/">กลับหน้ารับสินค้า</a></header>
    <div aria-live="polite">{error&&<p className={styles.error} role="alert">{error}</p>}{message&&<p className={styles.success}>{message}</p>}</div>
    {invite&&<section className={styles.card}><h2>คำเชิญเข้าบริษัท</h2><p>ต้องเข้าสู่ระบบด้วยชื่อผู้ใช้ที่ได้รับเชิญ</p><button disabled={busy} onClick={async()=>{const result=await run({action:'acceptInvite',token:invite},'เข้าร่วมบริษัทแล้ว');if(result)location.assign('/');}}>ยอมรับคำเชิญ</button><button className={styles.secondary} onClick={()=>{setInvite('');history.replaceState(null,'','/companies');}}>ปิดคำเชิญ</button></section>}
    <section className={styles.card}><h2>บริษัทที่เข้าใช้งานได้</h2><div className={styles.companyGrid}>{state.companies.map(c=><article key={c.id}><strong>{c.name}</strong><span>{c.code}</span><button className={styles.secondary} disabled={busy||state.selectedCompany===c.id} onClick={async()=>{if(confirm('เปลี่ยนบริษัทและเปิดหน้าใหม่? ข้อมูลที่ยังไม่บันทึกจะหายไป')){const result=await run({action:'switch',companyId:c.id},'เปลี่ยนบริษัทแล้ว');if(result)location.assign('/');}}}>{state.selectedCompany===c.id?'กำลังใช้งาน':'เข้าใช้งาน'}</button></article>)}</div>{!state.companies.length&&<p>ยังไม่มีบริษัทที่เข้าใช้งานได้ กรุณารับคำเชิญหรือติดต่อเจ้าของ Tenant</p>}</section>
    <label className={styles.tenantSelect}>Tenant <select value={tenant} onChange={e=>setTenant(e.target.value)}>{state.tenants.map(t=><option key={t.id} value={t.id}>{t.name} · {t.role}</option>)}</select></label>
    {canCreate&&<section className={styles.card}><h2>สร้างบริษัทเพิ่ม</h2><form onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const result=await run({action:'createCompany',tenantId:tenant,...formData(form)},'สร้างบริษัทแล้ว เลือกเข้าใช้งานได้ด้านบน');if(result)form.reset();}}><label>รหัสบริษัท<input name="code" pattern={"[A-Za-z0-9_\\-]{1,64}"} maxLength={64} required /></label><label>ชื่อบริษัท<input name="name" maxLength={200} required /></label><button disabled={busy}>สร้างบริษัท</button></form></section>}
    {!!companies.length&&<>
      <section className={styles.card}><h2>สมาชิกของบริษัท</h2><div className={styles.tableWrap}><table><thead><tr><th>บริษัท</th><th>ชื่อผู้ใช้</th><th>สิทธิ์</th><th>สถานะ</th></tr></thead><tbody>{state.companyMembers.filter(m=>m.tenant_id===tenant).map(m=><tr key={m.company_id+m.identity}><td>{companyName(m.company_id)}</td><td>{m.display_name||m.username||m.identity}</td><td>{m.role}</td><td>{m.active?'ใช้งาน':'ปิดสิทธิ์'}</td></tr>)}</tbody></table></div>
      <form onSubmit={e=>{e.preventDefault();const data=formData(e.currentTarget);run({action:'setCompanyMember',tenantId:tenant,companyId:data.companyId,identity:data.identity,role:data.role,active:data.active==='true'},'บันทึกสิทธิ์บริษัทแล้ว');}}>
        <label>บริษัท<select name="companyId">{companies.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>สมาชิก Tenant<select name="identity" required><option value="">เลือกสมาชิก</option>{members.map(m=><option key={m.identity} value={m.identity}>{m.display_name||m.username||m.identity}</option>)}</select></label>
        <label>สิทธิ์<select name="role">{roles.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label>สถานะ<select name="active"><option value="true">ใช้งาน</option><option value="false">ปิดสิทธิ์บริษัทนี้</option></select></label><button disabled={busy}>บันทึกสิทธิ์บริษัท</button>
      </form></section>
      <section className={styles.card}><h2>เชิญสมาชิก</h2><p>สร้างลิงก์แล้วส่งให้ผู้รับด้วยตนเอง ผู้รับต้องใช้ชื่อผู้ใช้ตรงกับคำเชิญ ลิงก์มีอายุ 7 วัน</p>
        <form onSubmit={async e=>{e.preventDefault();const data=formData(e.currentTarget);const result=await run({action:'invite',tenantId:tenant,companyId:data.companyId,username:data.username,role:data.role},'สร้างคำเชิญแล้ว');if(result)setLink(new URL(result.inviteUrl,location.origin).href);}}>
          <label>บริษัท<select name="companyId">{companies.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>ชื่อผู้ใช้ที่เชิญ<input name="username" pattern={"[a-z0-9._\\-]{3,40}"} required /></label><label>สิทธิ์<select name="role">{roles.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><button disabled={busy}>สร้างลิงก์คำเชิญ</button>
        </form>{link&&<label>ลิงก์คำเชิญ (แสดงครั้งนี้เท่านั้น)<input readOnly value={link} onFocus={e=>e.currentTarget.select()} /></label>}
        <ul className={styles.invites}>{state.invitations.filter(i=>i.tenant_id===tenant).map(i=><li key={i.id}><span>{i.username} · {companyName(i.company_id)} · {i.company_role} · หมดอายุ {new Date(i.expires_at).toLocaleDateString('th-TH')}</span><button className={styles.secondary} disabled={busy} onClick={()=>run({action:'revokeInvite',id:i.id},'ยกเลิกคำเชิญแล้ว')}>ยกเลิกคำเชิญ</button></li>)}</ul>
      </section>
      <section className={styles.card}><h2>การเชื่อมต่อ FlowAccount รายบริษัท</h2><p>ค่าลับจะเข้ารหัสบนเซิร์ฟเวอร์และไม่แสดงกลับมา การบันทึกส่วนนี้ยังไม่ส่งเอกสารไป FlowAccount การเปลี่ยนการเชื่อมต่อจะยกเลิกการอนุมัติร่างที่ยังไม่ส่ง เพื่อให้ตรวจทานใหม่</p><form onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;const data=formData(form);const result=await run({action:'saveFlow',companyId:data.companyId,environment:data.environment,clientId:data.clientId,clientSecret:data.clientSecret,allowSubmission:data.allowSubmission==='on'},'บันทึกการเชื่อมต่อแล้ว');if(result)form.reset();}}>
        <label>บริษัท<select name="companyId">{companies.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>สภาพแวดล้อม<select name="environment"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label><label>Client ID<input name="clientId" autoComplete="off" maxLength={4096} required /></label><label>Client Secret<input name="clientSecret" type="password" autoComplete="new-password" maxLength={4096} required /></label><label className={styles.checkbox}><input name="allowSubmission" type="checkbox" />อนุญาตให้บริษัทนี้ส่งเอกสาร เมื่อเซิร์ฟเวอร์อนุญาตสภาพแวดล้อมนั้นแล้ว</label><button disabled={busy}>บันทึกการเชื่อมต่อ</button>
      </form></section>
    </>}
    {current?.role==='owner'&&<section className={styles.card}><h2>เจ้าของและสมาชิก Tenant</h2><p>สิทธิ์ระดับ Tenant แยกจากสิทธิ์บริษัท ต้องมีเจ้าของที่ active อย่างน้อยหนึ่งคน</p><div className={styles.tableWrap}><table><thead><tr><th>ชื่อผู้ใช้</th><th>สิทธิ์ Tenant</th><th>สถานะ</th></tr></thead><tbody>{members.map(m=><tr key={m.identity}><td>{m.display_name||m.username||m.identity}</td><td>{m.role}</td><td>{m.status}</td></tr>)}</tbody></table></div><form onSubmit={e=>{e.preventDefault();if(confirm('ยืนยันเปลี่ยนสิทธิ์สมาชิก Tenant? การระงับจะมีผลต่อทุกบริษัทใน Tenant นี้'))run({action:'setTenantMember',tenantId:tenant,...formData(e.currentTarget)},'บันทึกสิทธิ์ Tenant แล้ว');}}>
      <label>สมาชิก<select name="identity">{members.map(m=><option key={m.identity} value={m.identity}>{m.display_name||m.username||m.identity}</option>)}</select></label><label>สิทธิ์ Tenant<select name="role"><option value="member">สมาชิก</option><option value="admin">ผู้ดูแล Tenant</option><option value="owner">เจ้าของ Tenant</option></select></label><label>สถานะ<select name="status"><option value="active">ใช้งาน</option><option value="suspended">ระงับ</option><option value="removed">ถอดจาก Tenant</option></select></label><button disabled={busy}>บันทึกสมาชิก Tenant</button>
    </form></section>}
  </main>;
}
