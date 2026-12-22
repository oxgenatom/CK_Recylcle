import { bangkokReportClock, validReportDate } from "./daily-summary";
import { formatMoney } from "../format-money";

export type LineCommand = { kind: "list" | "summary"; date: string; offset: number };
export type CommandRow = { id: string; paymentId: string | null; reference: string; recipient: string; bank: string; account: string; amount: string; paid: boolean };
export type CommandReport = { count: number; paidCount: number; total: string; paidTotal: string; pendingTotal: string; rows: CommandRow[] };
export const COMMAND_PAGE_SIZE = 20;

export function parseLineCommand(event: { type?: string; message?: { type?: string; text?: string }; postback?: { data?: string } }, now = new Date()): LineCommand | null {
  if (event.type === "message" && event.message?.type === "text") {
    const value = event.message.text?.trim();
    const kind = value === "รายการโอนเงิน" || value === "รายการรอโอน" || value === "รายการที่ต้องโอน" ? "list" : value === "สรุปรายการวันนี้" || value === "สรุปยอดรายวัน" ? "summary" : null;
    return kind ? { kind, date: bangkokReportClock(now).date, offset: 0 } : null;
  }
  if (event.type === "postback") {
    const match = /^ckpay:v1:(list|summary):(\d{4}-\d{2}-\d{2}):(\d{1,6})$/.exec(event.postback?.data || "");
    if (match && validReportDate(match[2]) && Number(match[3]) % COMMAND_PAGE_SIZE === 0)
      return { kind: match[1] as LineCommand["kind"], date: match[2], offset: Number(match[3]) };
  }
  return null;
}
export function shortBank(name: string) {
  const names: [RegExp, string][] = [[/กสิกร|kasikorn/i,"KBANK"],[/กรุงเทพ|bangkok/i,"BBL"],[/ไทยพาณิชย์|scb|siam commercial/i,"SCB"],[/กรุงไทย|krung thai|krungthai/i,"KTB"],[/กรุงศรี|ayudhya/i,"BAY"],[/ทหารไทย|ธนชาต|ttb/i,"TTB"],[/ออมสิน|government savings/i,"GSB"],[/เกษตร|ธ\.ก\.ส/i,"BAAC"],[/ยูโอบี|uob/i,"UOB"],[/เงินสด|cash/i,"เงินสด"]];
  return names.find(([pattern])=>pattern.test(name))?.[1] || name.slice(0,12) || "—";
}
const label = (text: string, extra: Record<string, unknown> = {}) => {
  const {width,...properties}=extra;
  const content={type:"text",text:text.slice(0,200)||"—",size:"xxs",wrap:false,maxLines:1,...properties};
  return width?{type:"box",layout:"vertical",width,flex:0,contents:[content]}:content;
};
export function buildLineCommandMessages(command: LineCommand, report: CommandReport, origin: string) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password || !validReportDate(command.date)) throw Error("invalid_command_origin_or_date");
  const [year,month,day]=command.date.split("-").map(Number);
  const date = `${day}/${month}/${year+543}`;
  const title = command.kind === "summary" ? "สรุปรายการวันนี้" : "รายการรอโอน";
  const hasMore = command.offset + report.rows.length < report.count;
  const chunks: CommandRow[][] = [];
  for(let i=0;i<report.rows.length;i+=10)chunks.push(report.rows.slice(i,i+10));
  if(!chunks.length)chunks.push([]);
  const contents = chunks.map((rows,index)=>({
    type: "bubble", size: "giga",
    header: { type: "box", layout: "vertical", spacing: "sm", backgroundColor: "#EAF5EF", contents: [
      label(title,{size:"md",weight:"bold",color:"#17644B"}),
      label(`วันที่ ${date} · ทั้งหมด ${report.count} รายการ`,{size:"xs"}),
      label(`รวม ${formatMoney(report.total)} บาท`,{size:"sm",weight:"bold"}),
      ...(command.kind === "summary" ? [label(`✓ โอนแล้ว ${report.paidCount} · ${formatMoney(report.paidTotal)} บาท`,{color:"#17644B"})] : []),
      label(`✗ รอโอน ${report.count-report.paidCount} · ${formatMoney(report.pendingTotal)} บาท`,{color:"#A33C28"}),
    ]},
    body: { type: "box", layout: "vertical", paddingAll: "sm", contents: [
      { type:"box",layout:"horizontal",spacing:"xs",contents:[label("สถานะ",{width:"24px",flex:0}),label("เลขที่",{width:"49px",flex:0}),label("ชื่อ",{flex:1}),label("ยอด",{width:"62px",flex:0,align:"end"}),label("บัญชี",{width:"28px",flex:0}),label("ธนาคาร",{width:"43px",flex:0})]},
      ...rows.map((row,i)=>{
        const detail=base.origin+(row.paymentId?"/payments/"+row.paymentId:"/");
        const reference=/^CK-\d{8}-(\d+)$/.exec(row.reference)?.[1];
        return {type:"box",layout:"horizontal",spacing:"xs",alignItems:"center",height:"40px",backgroundColor:i%2?"#F3F6F5":"#FFFFFF",contents:[
          label(row.paid?"✓":"✗",{width:"24px",flex:0,align:"center",color:row.paid?"#17835D":"#C23E29",size:"sm",weight:"bold"}),
          label(reference?"CK-"+reference:row.reference,{width:"49px",flex:0,action:{type:"uri",label:row.reference.slice(0,20),uri:detail}}),
          label(row.recipient.slice(0,80),{flex:1,action:{type:"uri",label:"ดูรายการและเอกสาร",uri:detail}}),
          label(formatMoney(row.amount),{width:"62px",flex:0,align:"end",weight:"bold"}),
          {type:"box",layout:"vertical",width:"28px",flex:0,contents:[label(/^\d{6,20}$/.test(row.account)?"⧉":"—",{align:"center",size:"md",color:"#187FAC"})],...(/^\d{6,20}$/.test(row.account)?{action:{type:"clipboard",label:"คัดลอกเลขบัญชี",clipboardText:row.account}}:{})},
          label(shortBank(row.bank),{width:"43px",flex:0,align:"center"}),
        ]};
      }),
      ...(!rows.length?[label(report.count?"ไม่มีรายการในหน้านี้":command.kind==="list"?"ไม่มีรายการรอโอนของวันที่เลือก":"ไม่มีรายการของวันที่เลือก",{size:"sm",margin:"lg"})]:[]),
    ]},
    footer:{type:"box",layout:"vertical",spacing:"sm",contents:[
      label(`แสดง ${rows.length?command.offset+index*10+1:0}–${rows.length?command.offset+index*10+rows.length:0} / ${report.count} · แตะ ⧉ คัดลอกบัญชี`,{size:"xxs"}),
      label("✓ ยืนยันโอนแล้ว · ✗ ยังไม่ยืนยัน · แตะชื่อดูข้อมูลเต็ม",{size:"xxs"}),
      ...(index===chunks.length-1&&hasMore?[{type:"button",height:"sm",action:{type:"postback",label:"ดูรายการถัดไป",data:`ckpay:v1:${command.kind}:${command.date}:${command.offset+COMMAND_PAGE_SIZE}`}}]:[]),
      {type:"button",height:"sm",action:{type:"message",label:"อัปเดตรายการวันนี้",text:command.kind==="summary"?"สรุปรายการวันนี้":"รายการโอนเงิน"}},
    ]},
  }));
  const message={type:"flex",altText:`${title} ${date} · ${report.count} รายการ · ${formatMoney(report.total)} บาท`,contents:contents.length===1?contents[0]:{type:"carousel",contents}};
  if(Buffer.byteLength(JSON.stringify(message))>45000)throw Error("command_message_too_large");
  return [message];
}
