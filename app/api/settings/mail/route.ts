import { authenticatedIdentity,mutationGuard,HttpError } from "@/lib/auth";
import { canManageSystemMail,systemMailStatus,saveSystemMail,testSystemMail } from "@/lib/system-mail-settings";
import { limitedBody } from "@/lib/limited-body";
import { z } from "zod";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=30;
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
async function handle(req:Request) {
  try {
    const identity=await authenticatedIdentity();
    if(req.method==="GET"&&new URL(req.url).searchParams.get("capability")==="1")return Response.json({canManage:canManageSystemMail(identity.id)},{headers});
    if(!canManageSystemMail(identity.id))throw new HttpError(403,"เฉพาะผู้ดูแลระบบหลัก");
    if(req.method==="GET")return Response.json(await systemMailStatus(identity.id),{headers});
    mutationGuard(req,false);
    const input=JSON.parse(new TextDecoder().decode(await limitedBody(req,8000)));
    return Response.json(req.method==="PUT"?await saveSystemMail(identity.id,input):await testSystemMail(identity.id,input),{headers});
  } catch(error) {
    const status=error instanceof HttpError?error.status:error instanceof z.ZodError||error instanceof SyntaxError?400:503;
    return Response.json({error:error instanceof HttpError?error.message:status===400?"ข้อมูล SMTP ไม่ถูกต้อง กรุณาตรวจช่องที่กรอก":"ระบบตั้งค่าอีเมลยังไม่พร้อม กรุณาลองใหม่"},{status,headers});
  }
}
export const GET=handle;
export const PUT=handle;
export const POST=handle;
