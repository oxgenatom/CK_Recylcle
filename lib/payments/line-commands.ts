import "server-only";
import type { Pool } from "pg";
import { paymentLineScope, type LineEnvironment } from "./line";
import { buildLineCommandMessages, COMMAND_PAGE_SIZE, type CommandReport, type LineCommand } from "./line-command-message";

export type CommandEvent = { webhookEventId?: string; replyToken?: string; timestamp?: number; source?: {type?:string;groupId?:string;userId?:string} };
export function lineCommandEventKey(company: string, eventId: string, env: LineEnvironment = process.env) {
  return env.CK_MULTI_TENANT_ENABLED === "true" ? company + ":" + eventId : eventId;
}
export async function readLineCommandReport(pool: Pool, company: string, env: LineEnvironment, command: LineCommand): Promise<CommandReport> {
  const scope=paymentLineScope(env);
  const data=await pool.query(`WITH entries AS (
    SELECT d.id,p.id AS payment_id,COALESCE(NULLIF(d.body->>'reference',''),d.flow_number) AS reference,
      COALESCE(p.recipient_name,NULLIF(d.body->'bank'->>'accountName',''),d.body->'supplier'->>'name','') AS recipient,
      COALESCE(p.bank_name,d.body->'bank'->>'name','') AS bank,COALESCE(p.account_number,d.body->'bank'->>'accountNumber','') AS account,
      COALESCE(p.amount,d.total) AS amount,COALESCE(p.status='paid',false) AS paid
    FROM receiving_documents d LEFT JOIN LATERAL (SELECT * FROM payment_requests r WHERE r.source_document_id=d.id AND r.company_id=d.company_id AND r.mode=d.mode AND r.environment=$3 ORDER BY r.created_at DESC LIMIT 1) p ON true
    WHERE d.company_id=$1 AND d.mode=$2 AND COALESCE(d.body->>'catalogEnvironment',CASE WHEN d.mode='mock' THEN 'mock' ELSE 'sandbox' END)=$3
      AND d.body->>'date'=$4 AND d.status='synced' AND COALESCE(d.flow_document_status,'active')='active'
      AND (NOT $7::boolean OR p.status IS NULL OR p.status NOT IN ('cancelled','returned'))
    UNION ALL
    SELECT p.id,p.id,p.payment_no,p.recipient_name,p.bank_name,p.account_number,p.amount,p.status='paid' FROM payment_requests p
    WHERE p.company_id=$1 AND p.mode=$2 AND p.environment=$3 AND p.source_document_id IS NULL AND p.status IN ('pending','paid')
      AND p.created_at>=($4::date::timestamp AT TIME ZONE 'Asia/Bangkok') AND p.created_at<(($4::date+1)::timestamp AT TIME ZONE 'Asia/Bangkok')
  ), filtered AS (SELECT * FROM entries WHERE NOT $7::boolean OR NOT paid),
  page AS (SELECT * FROM filtered ORDER BY reference,id LIMIT $5 OFFSET $6)
  SELECT (SELECT count(*)::int FROM filtered) AS count,(SELECT count(*)::int FROM filtered WHERE paid) AS paid_count,
    (SELECT COALESCE(sum(amount),0)::text FROM filtered) AS total,(SELECT COALESCE(sum(amount),0)::text FROM filtered WHERE paid) AS paid_total,
    (SELECT COALESCE(sum(amount),0)::text FROM filtered WHERE NOT paid) AS pending_total,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'paymentId',payment_id,'reference',reference,'recipient',recipient,'bank',bank,'account',account,'amount',amount::text,'paid',paid) ORDER BY reference,id) FROM page),'[]') AS rows`,
    [company,scope.mode,scope.environment,command.date,COMMAND_PAGE_SIZE,command.offset,command.kind === "list"]);
  const r=data.rows[0];return {count:r.count,paidCount:r.paid_count,total:r.total,paidTotal:r.paid_total,pendingTotal:r.pending_total,rows:r.rows};
}

/** Membership is checked afresh; an unapproved chat never receives financial data. */
export async function commandSourceAllowed(source: CommandEvent["source"], group: string, token: string, fetcher: typeof fetch = fetch) {
  if(!/^C[0-9a-f]{32}$/i.test(group))return false;
  if(source?.type==="group")return source.groupId===group;
  if(source?.type!=="user"||!/^U[0-9a-f]{32}$/i.test(source.userId||""))return false;
  const response=await fetcher(`https://api.line.me/v2/bot/group/${group}/member/${source.userId}`,{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(5000)});
  if(!response.ok)return false;
  const profile=await response.json();return profile.userId===source.userId;
}
export async function handleLineCommand(pool: Pool, company: string, env: LineEnvironment, event: CommandEvent, command: LineCommand, fetcher: typeof fetch = fetch) {
  if(!event.replyToken||!event.webhookEventId||typeof event.timestamp!=="number"||Date.now()-event.timestamp>55000||event.timestamp>Date.now()+5000)return;
  const eventKey=lineCommandEventKey(company,event.webhookEventId,env);
  const scope=paymentLineScope(env),params=[company,scope.mode,scope.environment];
  const cfg=(await pool.query("SELECT enabled,approved_group_id,config_version FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3",params)).rows[0];
  if(!cfg?.enabled||!cfg.approved_group_id||!env.LINE_CHANNEL_ACCESS_TOKEN||!env.APP_BASE_URL)return;
  if((await pool.query('SELECT 1 FROM payment_line_command_replies WHERE event_id=$1',[eventKey])).rowCount)return;
  let allowed=false;
  try{allowed=await commandSourceAllowed(event.source,cfg.approved_group_id,env.LINE_CHANNEL_ACCESS_TOKEN,fetcher);}catch{return;}
  const messages=allowed?buildLineCommandMessages(command,await readLineCommandReport(pool,company,env,command),env.APP_BASE_URL):[{type:"text",text:"เมนูนี้ใช้ได้เฉพาะสมาชิกกลุ่มจ่ายเงินที่บริษัทอนุมัติ กรุณาใช้บัญชี LINE ที่อยู่ในกลุ่มนั้น หรือพิมพ์คำสั่งในกลุ่มจ่ายเงิน"}];
  const claim=await pool.query("INSERT INTO payment_line_command_replies(event_id,company_id,mode,environment,command,report_date,page_offset,state) VALUES($1,$2,$3,$4,$5,$6,$7,'sending') ON CONFLICT DO NOTHING RETURNING event_id",[eventKey,...params,command.kind,command.date,command.offset]);
  if(!claim.rowCount)return;
  const finish=async(state:string,status:number|null=null,requestId:string|null=null)=>{await pool.query('UPDATE payment_line_command_replies SET state=$2,response_status=$3,request_id=$4,finished_at=now() WHERE event_id=$1',[eventKey,state,status,requestId]);};
  const current=(await pool.query('SELECT 1 FROM payment_line_settings WHERE company_id=$1 AND mode=$2 AND environment=$3 AND enabled AND approved_group_id=$4 AND config_version=$5',[...params,cfg.approved_group_id,cfg.config_version])).rowCount;
  if(!current){await finish('denied');return;}
  try{
    const response=await fetcher('https://api.line.me/v2/bot/message/reply',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({replyToken:event.replyToken,messages}),signal:AbortSignal.timeout(10000)});
    await finish(response.ok?(allowed?'accepted':'denied'):response.status>=500?'uncertain':'failed',response.status,response.headers.get('x-line-request-id'));
  }catch{await finish('uncertain');}
}
