import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticatedIdentity,selectedCompany,mutationGuard,HttpError } from "@/lib/auth";
import { TenantService } from "@/lib/tenancy";
import { multiTenantEnabled,companyCookie } from "@/lib/tenancy-config";
import { saveCompanyFlow } from "@/lib/company-flow";
import { limitedBody } from "@/lib/payments/http";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const privateHeaders={"Cache-Control":"private, no-store","Vary":"Cookie","X-Content-Type-Options":"nosniff"};
function companyResponse(companyId:string,body:unknown) {
  const response=NextResponse.json(body,{headers:privateHeaders});
  response.cookies.set(companyCookie,companyId,{httpOnly:true,secure:(process.env.NEXTAUTH_URL||"").startsWith("https:"),sameSite:"lax",path:"/",maxAge:8*3600});
  return response;
}
async function handle(req:Request) {
  try {
    if(req.method==='GET'&&new URL(req.url).searchParams.get('public')==='1') {
      return Response.json({signupEnabled:multiTenantEnabled()&&process.env.CK_SELF_SIGNUP_ENABLED!=='false'},{headers:privateHeaders});
    }
    if(!multiTenantEnabled()) throw new HttpError(404,"ยังไม่เปิดระบบหลายบริษัท");
    const service=new TenantService();
    if(req.method==='GET') {
      const identity=await authenticatedIdentity(true);
      const dashboard=await service.dashboard(identity.id);
      let selected:string|null=null;
      try { selected=(await selectedCompany(identity.id)).id; } catch(e) { if(!(e instanceof HttpError&&e.status===403)) throw e; }
      return Response.json({...dashboard,identity:identity.id,selectedCompany:selected},{headers:privateHeaders});
    }
    mutationGuard(req,false);
    const text=new TextDecoder().decode(await limitedBody(req,16000));
    const input=JSON.parse(text);
    if(input.action==='register') {
      if(process.env.CK_SELF_SIGNUP_ENABLED==='false') throw new HttpError(403,"ยังไม่เปิดรับสมัครสมาชิก");
      if(!process.env.NEXTAUTH_SECRET) throw new HttpError(503,"ยังไม่พร้อมรับสมัคร");
      const ip=(req.headers.get('x-real-ip')||req.headers.get('x-forwarded-for')?.split(',')[0]||'unknown').slice(0,200);
      const rateKey=createHmac('sha256',process.env.NEXTAUTH_SECRET).update('signup:'+ip).digest('hex');
      const signup=await service.signup(input,rateKey);
      return companyResponse(signup.companyId,signup);
    }
    const identity=await authenticatedIdentity();
    if(input.action==='switch') {
      const id=z.string().min(1).max(200).parse(input.companyId);
      await service.company(identity.id,id);
      return companyResponse(id,{ok:true});
    }
    if(input.action==='createCompany') return Response.json(await service.createCompany(identity.id,input),{headers:privateHeaders});
    if(input.action==='setCompanyMember') await service.setCompanyMember(identity.id,input);
    else if(input.action==='setTenantMember') await service.setTenantMember(identity.id,input);
    else if(input.action==='invite') {
      const invite=await service.invite(identity.id,input);
      return Response.json({id:invite.id,inviteUrl:'/companies?invite='+invite.token},{headers:privateHeaders});
    } else if(input.action==='acceptInvite') {
      const result=await service.acceptInvite(identity.id,z.string().parse(input.token));
      return companyResponse(result.companyId,{ok:true});
    } else if(input.action==='revokeInvite') await service.revokeInvite(identity.id,z.string().parse(input.id));
    else if(input.action==='saveFlow') return Response.json(await saveCompanyFlow(identity.id,input),{headers:privateHeaders});
    else throw new HttpError(400,"คำสั่งไม่ถูกต้อง");
    return Response.json({ok:true},{headers:privateHeaders});
  } catch(e) {
    const status=e instanceof HttpError?e.status:e instanceof z.ZodError||e instanceof SyntaxError?400:(e as {code?:string})?.code==='23505'?409:503;
    return Response.json({error:e instanceof HttpError?e.message:status===409?'ชื่อผู้ใช้ อีเมล หรือรหัสบริษัทซ้ำ':status===400?'ข้อมูลไม่ถูกต้อง กรุณาตรวจช่องที่กรอก':'บริการไม่พร้อม กรุณาลองใหม่'},{status,headers:privateHeaders});
  }
}
export const GET=handle;
export const POST=handle;
