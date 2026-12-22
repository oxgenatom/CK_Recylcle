import { test,expect,type BrowserContext,type Page } from "@playwright/test";
test.skip(process.env.CK_TENANCY_E2E!=="true","Run with playwright.tenancy.config.ts");
const password="Synthetic-Tenancy-Password-2026!";
async function register(page:Page,username:string,tenant:string,company:string) {
  await page.goto('/register');
  await page.getByLabel('ชื่อ Tenant / กลุ่มบริษัท').fill(tenant);
  await page.getByLabel('ชื่อบริษัทแรก').fill(company);
  await page.getByLabel('ชื่อผู้สมัคร').fill(username);
  await page.getByLabel('ชื่อผู้ใช้ (a-z, 0-9, จุด หรือขีด)').fill(username);
  await page.getByLabel('รหัสผ่านอย่างน้อย 12 ตัวอักษร').fill(password);
  await page.getByRole('button',{name:'สมัครและสร้างบริษัท'}).click();
  await expect(page.getByRole('heading',{name:'บริษัทและสมาชิก',exact:true})).toBeVisible();
}
async function state(context:BrowserContext) {const response=await context.request.get('/api/tenancy');expect(response.ok()).toBeTruthy();return response.json();}
async function mutate(context:BrowserContext,origin:string,data:unknown,company?:string) {return context.request.post('/api/tenancy',{data,headers:{Origin:origin,...(company?{'x-ck-company':company}:{})}});}

test('สมัคร สร้างบริษัท สลับ และเก็บข้อมูลจากแท็บเดิมในบริษัทเดิม',async({page,context,baseURL},testInfo)=>{
  const suffix=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,5);
  await register(page,'owner-'+suffix,'กลุ่มบริษัททดสอบ '+suffix,'บริษัทแรก '+suffix);
  const initial=await state(context);const first=initial.companies[0];
  const creation=page.getByRole('heading',{name:'สร้างบริษัทเพิ่ม'}).locator('..');
  await creation.getByLabel('รหัสบริษัท').fill('SECOND');await creation.getByLabel('ชื่อบริษัท',{exact:true}).fill('บริษัทที่สอง '+suffix);
  await creation.getByRole('button',{name:'สร้างบริษัท',exact:true}).click();
  await expect(page.getByText('สร้างบริษัทแล้ว เลือกเข้าใช้งานได้ด้านบน')).toBeVisible();
  let current=await state(context);expect(current.companies).toHaveLength(2);
  const second=current.companies.find((c:{id:string})=>c.id!==first.id);
  await expect(page.getByLabel('บริษัทที่กำลังใช้งาน',{exact:true}).locator(`option[value="${second.id}"]`)).toHaveCount(1);
  await page.screenshot({path:`.local/tenancy-${testInfo.project.name}.png`,fullPage:true});
  const oldTab=await context.newPage();await oldTab.goto('/');
  await expect(oldTab.getByLabel('บริษัทที่กำลังใช้งาน',{exact:true})).toHaveValue(first.id);
  await expect(oldTab.getByRole('button',{name:/สร้างใบรับสินค้า/})).toBeVisible();
  const originalScope=await oldTab.evaluate(()=>fetch('/api/me').then(r=>r.json()));
  expect(originalScope.company).toBe(first.id);
  await page.bringToFront();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByLabel('บริษัทที่กำลังใช้งาน',{exact:true}).selectOption(second.id);
  await expect(page.getByLabel('บริษัทที่กำลังใช้งาน',{exact:true})).toHaveValue(second.id);
  await expect(page.getByRole('button',{name:/สร้างใบรับสินค้า/})).toBeVisible();
  const newScope=await page.evaluate(()=>fetch('/api/me').then(r=>r.json()));
  const oldScope=await oldTab.evaluate(()=>fetch('/api/me').then(r=>r.json()));
  expect(newScope.company).toBe(second.id);expect(oldScope.company).toBe(first.id);
  const draft={supplierId:'101',buyer:'ignored',date:'2026-12-11',reference:'',notes:'tenant fixture',warehouse:'',po:'',vatMode:'none',discount:'0',items:[{productId:'201',quantity:'1',price:'8.50'}]};
  const result=await oldTab.evaluate(async draft=>{const response=await fetch('/api/receipts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(draft)});return {status:response.status,body:await response.json()};},draft);
  expect(result.status).toBe(200);expect(result.body.body.companyName).toBe(first.name);expect(result.body.body.buyer).toBe('owner-'+suffix);
  const other=await page.evaluate(id=>fetch('/api/receipts/'+id).then(r=>r.status),result.body.id);expect(other).toBe(404);
  const missing=await context.request.post('/api/receipts',{data:draft,headers:{Origin:baseURL!}});expect(missing.status()).toBe(409);
  await oldTab.close();
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1);expect(overflow).toBe(false);
});

test('คำเชิญข้าม Tenant สิทธิ์ viewer และการระงับสมาชิก',async({browser,baseURL})=>{
  const a=await browser.newContext({baseURL}),b=await browser.newContext({baseURL});
  try {
    const suffix=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,5);
    const one=await a.newPage(),two=await b.newPage();
    await register(one,'first-'+suffix,'Tenant A '+suffix,'Company A '+suffix);
    await register(two,'second-'+suffix,'Tenant B '+suffix,'Company B '+suffix);
    const sa=await state(a),sb=await state(b);const company=sa.companies[0],foreign=sb.companies[0];
    const forbidden=await mutate(b,baseURL!,{action:'switch',companyId:company.id});expect(forbidden.status()).toBe(403);
    const created=await mutate(a,baseURL!,{action:'invite',tenantId:company.tenant_id,companyId:company.id,username:'second-'+suffix,role:'viewer'});expect(created.ok()).toBeTruthy();
    const invitation=await created.json();await two.goto(invitation.inviteUrl);
    await two.getByRole('button',{name:'ยอมรับคำเชิญ',exact:true}).click();
    await expect(two.getByLabel('บริษัทที่กำลังใช้งาน',{exact:true})).toHaveValue(company.id);
    const joined=await state(b);expect(joined.companies).toHaveLength(2);expect(joined.companies.some((c:{id:string})=>c.id===foreign.id)).toBe(true);
    const role=await two.evaluate(()=>fetch('/api/me').then(r=>r.json()));expect(role.role).toBe('viewer');
    const escalation=await mutate(b,baseURL!,{action:'setCompanyMember',tenantId:company.tenant_id,companyId:company.id,identity:sb.identity,role:'admin',active:true});expect(escalation.status()).toBe(403);
    const ownRemoval=await mutate(a,baseURL!,{action:'setTenantMember',tenantId:company.tenant_id,identity:sa.identity,role:'member',status:'removed'});expect(ownRemoval.status()).toBe(409);
    const suspended=await mutate(a,baseURL!,{action:'setTenantMember',tenantId:company.tenant_id,identity:sb.identity,role:'member',status:'suspended'});expect(suspended.ok()).toBeTruthy();
    const denied=await two.evaluate(()=>fetch('/api/receipts').then(r=>r.status));expect(denied).toBe(403);
    const remaining=await state(b);expect(remaining.companies).toHaveLength(1);expect(remaining.companies[0].id).toBe(foreign.id);
  } finally {await a.close();await b.close();}
});
