import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import { activeMemberships } from "../tenancy-config";
import "server-only";
import { randomUUID, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import Decimal from "decimal.js";
import { calculate } from "../money";
import { db } from "../db";
import { HttpError } from "../http-error";
import type { Actor, Snapshot } from "../model";
import { loadCompanyFlowEnvironment } from "../company-flow";
import { reserve } from "../flowaccount/budget";
import {
  syncFlowBillBankNote,
  BillBankSyncError,
  type BillBankTarget,
} from "../flowaccount/payment-bank-note";
import {
  paymentInput,
  paymentCreateInput,
  paymentCapabilities,
  type Payment,
  type PaymentInput,
  type PaymentAttachment,
} from "./model";
import { inspectPaymentFile } from "./storage";
import { queuePaymentNotification } from "./notification-outbox";
import { BillCorrectionService } from "./bill-correction";
import {
  billCorrectionLocks,
  billCorrectionBusy,
  billCorrectionPending,
  canSubmitBillCorrection,
} from "./bill-correction-model";
import { syncFlowBillItems } from "../flowaccount/bill-items";
type Row = Record<string, any>;
type Client = Pick<PoolClient, "query">;
const bankDetailFields = [
  "recipientName",
  "bankName",
  "accountNumber",
] as const;
type BankDetails = Pick<PaymentInput, (typeof bankDetailFields)[number]>;
function bankDetails(payment: BankDetails): BankDetails {
  return {
    recipientName: payment.recipientName,
    bankName: payment.bankName,
    accountNumber: payment.accountNumber,
  };
}
export async function paymentScope(
  company?: string,
  pool?: Pick<Pool, "query">,
) {
  const env = await loadCompanyFlowScope(company, process.env, pool);
  return {
    mode: env.FLOW_MODE === "live" ? "live" : "mock",
    environment:
      env.FLOW_MODE === "live" ? env.FLOW_ENVIRONMENT || "sandbox" : "mock",
  };
}
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
export function mapPayment(r: Row): Payment {
  return {
    id: r.id,
    paymentNo: r.payment_no,
    status: r.status,
    version: r.version,
    recipientName: r.recipient_name,
    bankName: r.bank_name,
    accountNumber: r.account_number,
    amount: r.amount,
    description: r.description,
    createdBy: r.created_by,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    paidAt: iso(r.paid_at),
    confirmedAt: iso(r.confirmed_at),
    paidBy: r.paid_by,
    reason: r.reason || "",
    notificationStatus: r.notification_status || "none",
    sourceDocumentId: r.source_document_id || null,
    sourceVersion: r.source_document_version || null,
    sourceReference: r.source_snapshot?.sourceReference || null,
  };
}
function mapAttachment(r: Row): PaymentAttachment {
  return {
    id: r.id,
    paymentId: r.payment_id,
    type: r.type,
    name: r.original_name,
    mime: r.mime,
    size: r.size,
    uploadedBy: r.uploaded_by,
    createdAt: iso(r.created_at)!,
  };
}
const versionInput = z.number().int().positive();
function canSubmitPayment(row: Row, a: Actor) {
  return (
    paymentCapabilities(mapPayment(row), a).canSubmit ||
    canSubmitBillCorrection(row, a)
  );
}
function billSyncBusy(row: Row) {
  if (billCorrectionBusy(row)) return true;
  const sync = row.source_snapshot?.flowBillBankSync;
  return (
    ["preparing", "sending"].includes(sync?.state) &&
    Date.parse(sync.leaseUntil || "") > Date.now()
  );
}
function billSyncLocksEditing(row: Row) {
  if (billCorrectionLocks(row)) return true;
  return ["preparing", "sending", "uncertain"].includes(
    row.source_snapshot?.flowBillBankSync?.state,
  );
}
function needsBillBankSync(row: Row) {
  return (
    row.mode === "live" &&
    row.status === "returned" &&
    row.source_document_id &&
    (row.source_snapshot?.bankDetailsCorrection ||
      row.source_snapshot?.accountNumberCorrection)
  );
}
function keyCheck(k: string | undefined) {
  if (!k || !/^[a-zA-Z0-9._:-]{8,128}$/.test(k))
    throw new HttpError(400, "ต้องมี Idempotency-Key ความยาว 8–128 ตัวอักษร");
  return k;
}
export class PaymentService {
  constructor(
    private pool: Pool = db(),
    private syncBankNote: typeof syncFlowBillBankNote = syncFlowBillBankNote,
    private syncItems: typeof syncFlowBillItems = syncFlowBillItems,
  ) {}
  private async transaction<T>(a: Actor, run: (c: Client) => Promise<T>) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const m = await c.query(
        `SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,
        [a.company, a.id],
      );
      if (!m.rows.length || m.rows[0].role !== a.role)
        throw new HttpError(
          403,
          "สิทธิ์ผู้ใช้เปลี่ยนแล้ว กรุณาเข้าสู่ระบบใหม่",
        );
      const result = await run(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      if ((e as { code?: string }).code === "23505")
        throw new HttpError(409, "มีคำขอจ่ายสำหรับบิลนี้แล้ว หรือเลขรายการซ้ำ");
      throw e;
    } finally {
      c.release();
    }
  }
  private async source(c: Client, a: Actor, id: string, eligible = true) {
    z.uuid().parse(id);
    const s = await paymentScope(a.company, c);
    const result = await c.query(
      "SELECT id,version,status,body,total::text,flow_number,flow_document_status FROM receiving_documents WHERE id=$1 AND company_id=$2 AND mode=$3 AND COALESCE(body->>'catalogEnvironment',CASE WHEN mode='mock' THEN 'mock' ELSE 'sandbox' END)=$4 AND ($5 OR created_by=$6) FOR SHARE",
      [id, a.company, s.mode, s.environment, a.role === "admin", a.id],
    );
    if (!result.rowCount)
      throw new HttpError(404, "ไม่พบบิลต้นทางหรือไม่มีสิทธิ์");
    const r = result.rows[0];
    if (
      eligible &&
      (r.status !== "synced" ||
        (r.flow_document_status ?? "active") !== "active")
    )
      throw new HttpError(409, "บิลต้นทางต้องส่งสำเร็จและมีสถานะใช้งานอยู่");
    const bank = r.body.bank;
    if (
      eligible &&
      (!bank?.name ||
        !bank.accountName ||
        !/^\d{6,20}$/.test(bank.accountNumber || ""))
    )
      throw new HttpError(409, "บิลต้นทางยังไม่มีข้อมูลบัญชีครบถ้วน");
    const sourceReference = r.body.reference || r.flow_number || r.id;
    return {
      sourceDocumentId: r.id,
      sourceVersion: r.version,
      sourceReference,
      recipientName: String(bank?.accountName || "").trim(),
      bankName: String(bank?.name || "").trim(),
      accountNumber: String(bank?.accountNumber || "").trim(),
      amount: new Decimal(r.total).toFixed(2),
      description: "ชำระบิล " + sourceReference,
    };
  }
  private matchesSource(
    b: Pick<
      PaymentInput,
      "recipientName" | "bankName" | "accountNumber" | "amount"
    >,
    s: {
      recipientName: string;
      bankName: string;
      accountNumber: string;
      amount: string;
    },
  ) {
    return (
      b.recipientName === s.recipientName &&
      b.bankName === s.bankName &&
      b.accountNumber === s.accountNumber &&
      new Decimal(b.amount).equals(s.amount)
    );
  }
  private async lockPaymentSource(
    c: Client,
    a: Actor,
    id: string,
    validate: boolean,
  ) {
    const p = await this.row(c, a, id);
    if (!p.source_document_id) return null;
    const source = await this.source(c, a, p.source_document_id, validate);
    const payment = mapPayment(p);
    const correction = p.source_snapshot?.accountNumberCorrection;
    // Retain support for account corrections saved before bank details were editable.
    const correctedAccount =
      correction?.sourceAccountNumber === source.accountNumber &&
      correction?.accountNumber === payment.accountNumber;
    const bankCorrection = p.source_snapshot?.bankDetailsCorrection;
    const correctedBank = bankDetailFields.every(
      (field) =>
        bankCorrection?.source?.[field] === source[field] &&
        bankCorrection?.corrected?.[field] === payment[field],
    );
    // Check the original source values even when the payment uses corrected details.
    const paymentForSourceCheck = correctedBank
      ? { ...payment, ...bankDetails(source) }
      : correctedAccount
        ? { ...payment, accountNumber: source.accountNumber }
        : payment;
    if (
      validate &&
      (source.sourceVersion !== p.source_document_version ||
        !this.matchesSource(paymentForSourceCheck, source))
    )
      throw new HttpError(
        409,
        "บิลต้นทางเปลี่ยนแล้ว ให้ยกเลิกคำขอและสร้างใหม่จากบิลล่าสุด",
      );
    return source;
  }
  async sourceDetail(a: Actor, id: string) {
    return this.transaction(a, (c) => this.source(c, a, id));
  }
  private async row(c: Client, a: Actor, id: string, lock = false) {
    z.uuid().parse(id);
    const s = await paymentScope(a.company, c);
    const r = await c.query(
      `SELECT p.*,(SELECT state FROM payment_outbox o WHERE o.payment_id=p.id ORDER BY o.created_at DESC,o.id DESC LIMIT 1) AS notification_status FROM payment_requests p WHERE p.id=$1 AND p.company_id=$2 AND p.mode=$3 AND p.environment=$4 AND ($5 OR p.created_by=$6) ${lock ? "FOR UPDATE OF p" : ""}`,
      [id, a.company, s.mode, s.environment, a.role === "admin", a.id],
    );
    if (!r.rowCount) throw new HttpError(404, "ไม่พบรายการจ่ายเงิน");
    return r.rows[0];
  }
  private async event(
    c: Client,
    a: Actor,
    id: string,
    action: string,
    version: number,
    detail: unknown = {},
  ) {
    await c.query(
      "INSERT INTO payment_events(payment_id,company_id,actor,action,version,detail) VALUES($1,$2,$3,$4,$5,$6)",
      [id, a.company, a.id, action, version, JSON.stringify(detail)],
    );
  }
  private async idempotencyRecord(
    c: Client,
    a: Actor,
    operation: string,
    key: string | undefined,
    body: unknown,
  ) {
    const k = keyCheck(key),
      s = await paymentScope(a.company, c),
      hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    await c.query(
      "INSERT INTO payment_idempotency(company_id,mode,environment,actor,operation,key,request_hash) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
      [a.company, s.mode, s.environment, a.id, operation, k, hash],
    );
    const r = await c.query(
      "SELECT request_hash,response FROM payment_idempotency WHERE company_id=$1 AND mode=$2 AND environment=$3 AND actor=$4 AND operation=$5 AND key=$6 FOR UPDATE",
      [a.company, s.mode, s.environment, a.id, operation, k],
    );
    if (r.rows[0].request_hash !== hash)
      throw new HttpError(409, "Idempotency-Key นี้ถูกใช้กับข้อมูลอื่นแล้ว");
    return { k, s, response: r.rows[0].response };
  }
  private async idempotent<T>(
    c: Client,
    a: Actor,
    operation: string,
    key: string | undefined,
    body: unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    const { k, s, response } = await this.idempotencyRecord(
      c,
      a,
      operation,
      key,
      body,
    );
    if (response !== null) return response as T;
    const result = await run();
    await c.query(
      "UPDATE payment_idempotency SET response=$1 WHERE company_id=$2 AND mode=$3 AND environment=$4 AND actor=$5 AND operation=$6 AND key=$7",
      [
        JSON.stringify(result),
        a.company,
        s.mode,
        s.environment,
        a.id,
        operation,
        k,
      ],
    );
    return result;
  }
  private async outbox(c: Client, a: Actor, p: Payment, event: string) {
    await queuePaymentNotification(
      c,
      a.company,
      await paymentScope(a.company, c),
      p,
      event,
    );
  }
  async create(a: Actor, raw: unknown, key?: string) {
    const b = paymentCreateInput.parse(raw);
    return this.transaction(a, (c) =>
      this.idempotent(c, a, "create", key, b, async () => {
        if (!["editor", "admin"].includes(a.role))
          throw new HttpError(403, "ไม่มีสิทธิ์สร้างรายการ");
        const id = randomUUID(),
          s = await paymentScope(a.company, c);
        const source = b.sourceDocumentId
          ? await this.source(c, a, b.sourceDocumentId)
          : null;
        if (source && !this.matchesSource(b, source))
          throw new HttpError(409, "ชื่อ บัญชี หรือยอดเงินไม่ตรงกับบิลต้นทาง");
        const sequence = await c.query(
          "INSERT INTO payment_counters(company_id,mode,environment,last_number) VALUES($1,$2,$3,1) ON CONFLICT(company_id,mode,environment) DO UPDATE SET last_number=payment_counters.last_number+1 RETURNING last_number",
          [a.company, s.mode, s.environment],
        );
        const no =
          "PAY-" + String(sequence.rows[0].last_number).padStart(8, "0");
        const r = await c.query(
          "INSERT INTO payment_requests(id,company_id,mode,environment,payment_no,recipient_name,bank_name,account_number,amount,description,created_by,source_document_id,source_document_version,source_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *",
          [
            id,
            a.company,
            s.mode,
            s.environment,
            no,
            b.recipientName,
            b.bankName,
            b.accountNumber,
            b.amount,
            b.description,
            a.id,
            source?.sourceDocumentId || null,
            source?.sourceVersion || null,
            source ? JSON.stringify(source) : null,
          ],
        );
        await this.event(c, a, id, "created", 1);
        return { payment: mapPayment(r.rows[0]) };
      }),
    );
  }
  async update(a: Actor, id: string, raw: unknown) {
    const b = z
      .object({ version: versionInput, ...paymentInput.shape })
      .strict()
      .parse(raw);
    return this.transaction(a, async (c) => {
      const source = await this.lockPaymentSource(c, a, id, true);
      const row = await this.row(c, a, id, true),
        p = mapPayment(row);
      if (billSyncLocksEditing(row))
        throw new HttpError(
          409,
          "กำลังตรวจผลอัปเดตบิล FlowAccount กรุณาส่งคำขออีกครั้งเพื่อตรวจสอบก่อนแก้ข้อมูล",
        );
      if (!paymentCapabilities(p, a).canEdit)
        throw new HttpError(403, "แก้ไขได้เฉพาะรายการร่างหรือส่งกลับของตนเอง");
      if (p.version !== b.version)
        throw new HttpError(409, "รายการเปลี่ยนแล้ว กรุณาเปิดใหม่");
      if (
        source &&
        !this.matchesSource(
          b,
          p.status === "returned" ? { ...source, ...bankDetails(b) } : source,
        )
      )
        throw new HttpError(
          409,
          p.status === "returned"
            ? "ยอดเงินของรายการที่ผูกบิลต้องตรงกับบิลต้นทาง"
            : "รายการที่ผูกบิลต้องใช้ชื่อ บัญชี และยอดจากบิลต้นทาง",
        );
      const accountChanged = b.accountNumber !== p.accountNumber;
      const bankChanged = bankDetailFields.some(
        (field) => b[field] !== p[field],
      );
      const snapshotPatch =
        source && p.status === "returned" && bankChanged
          ? {
              bankDetailsCorrection: {
                source: bankDetails(source),
                corrected: bankDetails(b),
              },
            }
          : null;
      const r = await c.query(
        "UPDATE payment_requests SET recipient_name=$1,bank_name=$2,account_number=$3,amount=$4,description=$5,source_snapshot=CASE WHEN $7::jsonb IS NULL THEN source_snapshot ELSE COALESCE(source_snapshot,'{}'::jsonb)||$7::jsonb END,version=version+1,updated_at=now() WHERE id=$6 RETURNING *",
        [
          b.recipientName,
          b.bankName,
          b.accountNumber,
          b.amount,
          b.description,
          id,
          snapshotPatch ? JSON.stringify(snapshotPatch) : null,
        ],
      );
      await this.event(c, a, id, "updated", p.version + 1, {
        ...(bankChanged
          ? {
              bankDetailsChange: { from: bankDetails(p), to: bankDetails(b) },
            }
          : {}),
        ...(accountChanged
          ? {
              accountNumberChange: {
                from: p.accountNumber,
                to: b.accountNumber,
              },
            }
          : {}),
      });
      return { payment: mapPayment(r.rows[0]) };
    });
  }
  async submit(a: Actor, id: string, raw: unknown, key?: string) {
    const b = z.object({ version: versionInput }).strict().parse(raw);
    keyCheck(key);
    // Bind retries to the reviewed version before any external financial write.
    const previous = await this.transaction(a, async (c) => {
      const row = await this.row(c, a, id),
        p = mapPayment(row);
      const record = await this.idempotencyRecord(c, a, "submit:" + id, key, b);
      if (record.response === null) {
        if (p.version !== b.version)
          throw new HttpError(409, "รายการเปลี่ยนแล้ว กรุณาเปิดใหม่");
        if (!canSubmitPayment(row, a))
          throw new HttpError(403, "ไม่มีสิทธิ์ส่งคำขอจ่ายนี้");
      }
      return record;
    });
    if (previous.response !== null)
      return previous.response as { payment: Payment };
    await new BillCorrectionService(this.pool, this.syncItems).apply(
      a,
      id,
      b.version,
    );
    const claim = await this.transaction(a, async (c) => {
      if (!needsBillBankSync(await this.row(c, a, id))) return null;
      const source = await this.lockPaymentSource(c, a, id, true);
      const row = await this.row(c, a, id, true),
        payment = mapPayment(row);
      if (!needsBillBankSync(row)) return null;
      if (!canSubmitPayment(row, a))
        throw new HttpError(403, "ไม่มีสิทธิ์ส่งคำขอจ่ายนี้");
      if (payment.version !== b.version)
        throw new HttpError(409, "รายการเปลี่ยนแล้ว กรุณาเปิดใหม่");
      if (billSyncBusy(row))
        throw new HttpError(
          409,
          "กำลังอัปเดตหมายเหตุบิล FlowAccount กรุณารอสักครู่",
        );
      const previous = row.source_snapshot?.flowBillBankSync;
      const document = (
        await c.query(
          "SELECT body,flow_id,flow_number FROM receiving_documents WHERE id=$1 AND company_id=$2",
          [row.source_document_id, a.company],
        )
      ).rows[0];
      if (!source || !document?.flow_id || !document.flow_number)
        throw new HttpError(409, "ยังไม่พบบิลต้นทางใน FlowAccount");
      const leaseToken = randomUUID();
      const sync = {
        state: "preparing",
        version: payment.version,
        bank: bankDetails(payment),
        leaseToken,
        leaseUntil: new Date(Date.now() + 120000).toISOString(),
        updatedAt: new Date().toISOString(),
        checkpoint:
          previous?.version === payment.version &&
          ["uncertain", "preparing", "sending"].includes(previous.state)
            ? previous.checkpoint
            : undefined,
      };
      await c.query(
        "UPDATE payment_requests SET source_snapshot=jsonb_set(source_snapshot,'{flowBillBankSync}',$2::jsonb),updated_at=now() WHERE id=$1",
        [id, JSON.stringify(sync)],
      );
      return {
        leaseToken,
        version: payment.version,
        environment: row.environment,
        bank: bankDetails(payment),
        target: {
          documentId: row.source_document_id,
          flowId: String(document.flow_id),
          flowNumber: document.flow_number,
          body: document.body as Snapshot,
          bank: bankDetails(payment),
          recovery: sync.checkpoint,
        } satisfies BillBankTarget,
      };
    });
    if (claim) {
      let writeStarted = false;
      const updateSync = async (
        patch: Record<string, unknown>,
        beforeWrite = false,
      ) =>
        this.transaction(a, async (c) => {
          await this.lockPaymentSource(
            c,
            a,
            id,
            beforeWrite || patch.state === "synced",
          );
          const row = await this.row(c, a, id, true),
            p = mapPayment(row),
            sync = row.source_snapshot?.flowBillBankSync;
          const scope = await paymentScope(a.company, c);
          if (
            sync?.leaseToken !== claim.leaseToken ||
            p.version !== claim.version ||
            p.status !== "returned" ||
            !canSubmitPayment(row, a) ||
            scope.environment !== claim.environment ||
            !bankDetailFields.every((field) => p[field] === claim.bank[field])
          )
            throw new HttpError(
              409,
              "ข้อมูลหรือสิทธิ์เปลี่ยนระหว่างอัปเดตบิล กรุณาตรวจสอบใหม่",
            );
          if (beforeWrite && Date.parse(sync.leaseUntil) <= Date.now())
            throw new HttpError(409, "คำขอหมดเวลา กรุณาส่งใหม่เพื่อตรวจสอบบิล");
          const next = {
            ...sync,
            ...patch,
            updatedAt: new Date().toISOString(),
          };
          await c.query(
            "UPDATE payment_requests SET source_snapshot=jsonb_set(source_snapshot,'{flowBillBankSync}',$2::jsonb),updated_at=now() WHERE id=$1",
            [id, JSON.stringify(next)],
          );
          if (next.state === "synced")
            await this.event(c, a, id, "flow-bank-note-synced", p.version, {
              flowNumber: claim.target.flowNumber,
              bank: claim.bank,
            });
        });
      try {
        const env = await loadCompanyFlowEnvironment(
          a.company,
          process.env,
          this.pool,
        );
        if (env.FLOW_ENVIRONMENT !== claim.environment)
          throw new HttpError(
            409,
            "การเชื่อมต่อ FlowAccount เปลี่ยนแล้ว กรุณาตรวจสอบใหม่",
          );
        const identity = (value: Record<string, string | undefined>) =>
          createHash("sha256")
            .update(
              JSON.stringify([
                value.FLOW_ENVIRONMENT,
                value.FLOW_BASE_URL,
                value.FLOW_CLIENT_ID,
                value.FLOW_CLIENT_SECRET,
                value.FLOW_PRODUCTION_CLIENT_ID,
                value.FLOW_PRODUCTION_CLIENT_SECRET,
                value.FLOW_SANDBOX_WRITE_APPROVED,
                value.FLOW_PRODUCTION_SUBMISSION_ENABLED,
              ]),
            )
            .digest("hex");
        const connectionIdentity = identity(env);
        await this.syncBankNote(claim.target, env, {
          beforeRequest: () => reserve(a.company),
          beforeWrite: async (checkpoint) => {
            const current = await loadCompanyFlowEnvironment(
              a.company,
              process.env,
              this.pool,
            );
            if (identity(current) !== connectionIdentity)
              throw new HttpError(
                409,
                "การเชื่อมต่อ FlowAccount เปลี่ยนก่อนอัปเดตบิล กรุณาตรวจสอบใหม่",
              );
            await updateSync({ state: "sending", checkpoint }, true);
            writeStarted = true;
          },
        });
        await updateSync({
          state: "synced",
          leaseUntil: null,
          code: null,
          syncedAt: new Date().toISOString(),
        });
      } catch (error) {
        const uncertain =
          error instanceof BillBankSyncError ? error.uncertain : writeStarted;
        try {
          await updateSync({
            state: uncertain ? "uncertain" : "failed",
            leaseUntil: null,
            code:
              error instanceof BillBankSyncError
                ? error.code
                : "flow_bank_sync_failed",
          });
        } catch {
          /* Preserve the durable claim if access or scope was revoked. */
        }
        if (error instanceof HttpError) throw error;
        throw new HttpError(
          502,
          error instanceof BillBankSyncError
            ? error.message
            : "อัปเดตหมายเหตุบัญชีใน FlowAccount ไม่สำเร็จ กรุณากดส่งคำขออีกครั้งเพื่อตรวจสอบ",
        );
      }
    }
    return this.transition(a, id, "submit", b, key);
  }
  async transition(
    a: Actor,
    id: string,
    action: string,
    raw: unknown,
    key?: string,
  ) {
    if (!["submit", "return", "cancel", "confirm-paid"].includes(action))
      throw new HttpError(404, "ไม่พบคำสั่ง");
    const base = z.object({ version: versionInput });
    const b =
      action === "confirm-paid"
        ? base
            .extend({
              slipAttachmentId: z.uuid(),
              paidAt: z.string().datetime({ offset: true }),
              acknowledged: z.literal(true),
            })
            .strict()
            .parse(raw)
        : action === "return" || action === "cancel"
          ? base
              .extend({ reason: z.string().trim().min(1).max(1000) })
              .strict()
              .parse(raw)
          : base.strict().parse(raw);
    return this.transaction(a, async (c) => {
      const run = async () => {
        await this.lockPaymentSource(
          c,
          a,
          id,
          action === "submit" || action === "confirm-paid",
        );
        const row = await this.row(c, a, id, true),
          p = mapPayment(row);
        if (p.version !== b.version)
          throw new HttpError(409, "รายการเปลี่ยนแล้ว กรุณาตรวจข้อมูลล่าสุด");
        const caps = paymentCapabilities(p, a);
        if (action === "submit" && billCorrectionPending(row))
          throw new HttpError(
            409,
            "ต้องส่งแก้บิลเดิมใน FlowAccount ให้สำเร็จก่อนส่งคำขอจ่าย",
          );
        if (billSyncLocksEditing(row))
          throw new HttpError(
            409,
            "กำลังตรวจผลอัปเดตบิล FlowAccount กรุณาส่งคำขออีกครั้งเพื่อตรวจสอบ",
          );
        if (
          !(action === "submit"
            ? canSubmitPayment(row, a)
            : action === "return"
              ? caps.canReturn
              : action === "cancel"
                ? caps.canCancel
                : caps.canConfirmPaid)
        )
          throw new HttpError(403, "ไม่มีสิทธิ์ดำเนินการในสถานะนี้");
        if (action === "submit" && needsBillBankSync(row)) {
          const sync = row.source_snapshot?.flowBillBankSync;
          if (
            sync?.state !== "synced" ||
            sync.version !== p.version ||
            !bankDetailFields.every((field) => sync.bank?.[field] === p[field])
          )
            throw new HttpError(
              409,
              "ต้องอัปเดตข้อมูลบัญชีในหมายเหตุบิล FlowAccount ก่อนส่งคำขอจ่ายใหม่",
            );
        }
        let slipId: string | null = null,
          paidAt: string | null = null;
        if (action === "confirm-paid") {
          const cb = z
            .object({
              slipAttachmentId: z.uuid(),
              paidAt: z.string().datetime({ offset: true }),
            })
            .parse(b);
          if (new Date(cb.paidAt).getTime() > Date.now() + 5 * 60 * 1000)
            throw new HttpError(400, "เวลาโอนต้องไม่อยู่ในอนาคต");
          const slip = await c.query(
            "SELECT id FROM payment_attachments WHERE id=$1 AND payment_id=$2 AND company_id=$3 AND type='slip' AND uploaded_by=$4",
            [cb.slipAttachmentId, id, a.company, a.id],
          );
          if (!slip.rowCount)
            throw new HttpError(400, "ต้องแนบสลิปของรายการนี้โดยผู้ยืนยัน");
          slipId = cb.slipAttachmentId;
          paidAt = cb.paidAt;
          await c.query(
            "UPDATE payment_outbox SET state='suppressed',lease_until=NULL WHERE payment_id=$1 AND event_type='submitted' AND state='queued' AND attempts=0",
            [id],
          );
        }
        const next = {
          submit: "pending",
          return: "returned",
          cancel: "cancelled",
          "confirm-paid": "paid",
        }[action];
        const reason = "reason" in b ? b.reason : "";
        const r = await c.query(
          `UPDATE payment_requests SET status=$1,version=version+1,reason=$2,updated_at=now(),submitted_at=CASE WHEN $1='pending' THEN now() ELSE submitted_at END,paid_by=CASE WHEN $1='paid' THEN $3 ELSE paid_by END,paid_at=COALESCE($4::timestamptz,paid_at),confirmed_at=CASE WHEN $1='paid' THEN now() ELSE confirmed_at END,slip_attachment_id=COALESCE($5::uuid,slip_attachment_id) WHERE id=$6 RETURNING *`,
          [next, reason, a.id, paidAt, slipId, id],
        );
        const updated = mapPayment(r.rows[0]);
        await this.event(c, a, id, action, updated.version, {
          reason,
          slipAttachmentId: slipId,
          paidAt,
        });
        if (action === "submit" || action === "confirm-paid")
          await this.outbox(
            c,
            a,
            updated,
            action === "submit" ? "submitted" : "paid",
          );
        return { payment: updated };
      };
      return action === "submit" || action === "confirm-paid"
        ? this.idempotent(c, a, action + ":" + id, key, b, run)
        : run();
    });
  }
  async list(
    a: Actor,
    query: { scope?: string; status?: string; q?: string; cursor?: string },
  ) {
    const s = await paymentScope(a.company, this.pool);
    const limit = 50;
    const status = query.status || "";
    if (
      status &&
      !["draft", "pending", "returned", "paid", "cancelled"].includes(status)
    )
      throw new HttpError(400, "สถานะไม่ถูกต้อง");
    const offset = query.cursor ? Number(query.cursor) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
      throw new HttpError(400, "cursor ไม่ถูกต้อง");
    return this.transaction(a, async (c) => {
      const r = await c.query(
        `SELECT p.*,(SELECT state FROM payment_outbox o WHERE o.payment_id=p.id ORDER BY o.created_at DESC,o.id DESC LIMIT 1) AS notification_status FROM payment_requests p WHERE p.company_id=$1 AND p.mode=$2 AND p.environment=$3 AND ($4 OR p.created_by=$5) AND ($6='' OR p.status=$6) AND ($7='' OR p.payment_no ILIKE $7 OR p.recipient_name ILIKE $7) ORDER BY p.created_at DESC,p.id DESC LIMIT $8 OFFSET $9`,
        [
          a.company,
          s.mode,
          s.environment,
          a.role === "admin" && query.scope !== "mine",
          a.id,
          status,
          query.q ? "%" + query.q.slice(0, 100) + "%" : "",
          limit + 1,
          offset,
        ],
      );
      return {
        items: r.rows.slice(0, limit).map(mapPayment),
        nextCursor: r.rows.length > limit ? String(offset + limit) : null,
      };
    });
  }
  async detail(a: Actor, id: string) {
    return this.transaction(a, async (c) => {
      const row = await this.row(c, a, id),
        p = mapPayment(row),
        sync = row.source_snapshot?.flowBillBankSync;
      const visibleSync =
        sync &&
        bankDetailFields.every((field) => sync.bank?.[field] === p[field])
          ? sync
          : sync
            ? { ...sync, state: "pending", code: "bank_changes_pending" }
            : null;
      const capabilities = paymentCapabilities(p, a);
      capabilities.canSubmit = canSubmitPayment(row, a);
      if (billSyncLocksEditing(row)) {
        capabilities.canEdit = false;
        capabilities.canCancel = false;
      }
      if (billSyncBusy(row)) capabilities.canSubmit = false;
      const attachments = await c.query(
        "SELECT id,payment_id,type,original_name,mime,size,uploaded_by,created_at FROM payment_attachments WHERE payment_id=$1 ORDER BY created_at",
        [id],
      );
      const events = await c.query(
        "SELECT id,actor,action,version,detail,created_at FROM payment_events WHERE payment_id=$1 ORDER BY id",
        [id],
      );
      return {
        billItemsSync: row.source_snapshot?.billCorrection
          ? {
              state: row.source_snapshot.billCorrection.state,
              updatedAt: row.source_snapshot.billCorrection.updatedAt,
              oldTotal: row.source_snapshot.billCorrection.before
                ? calculate(row.source_snapshot.billCorrection.before).total
                : null,
              newTotal: row.source_snapshot.billCorrection.totals?.total,
              reason: row.source_snapshot.billCorrection.reason,
            }
          : null,
        flowBillBankSync: visibleSync
          ? {
              state: visibleSync.state,
              code: visibleSync.code || null,
              updatedAt: visibleSync.updatedAt,
              syncedAt: visibleSync.syncedAt || null,
            }
          : null,
        flowSlipSync:
          (
            await c.query(
              `SELECT state,error_code AS code,filename,target_flow_number AS "flowNumber",uploaded_at AS "uploadedAt" FROM payment_slip_sync_jobs WHERE payment_id=$1 AND company_id=$2 AND mode=$3 AND environment=$4`,
              [
                id,
                a.company,
                (await paymentScope(a.company, c)).mode,
                (await paymentScope(a.company, c)).environment,
              ],
            )
          ).rows[0] || null,
        payment: p,
        attachments: attachments.rows.map(mapAttachment),
        events: events.rows.map((e) => ({
          ...e,
          createdAt: iso(e.created_at),
        })),
        capabilities,
      };
    });
  }
  async upload(
    a: Actor,
    id: string,
    type: string,
    name: string,
    bytes: Uint8Array,
  ) {
    if (!["supporting", "slip"].includes(type))
      throw new HttpError(400, "ประเภทไฟล์ไม่ถูกต้อง");
    const file = inspectPaymentFile(bytes, name);
    return this.transaction(a, async (c) => {
      const p = mapPayment(await this.row(c, a, id, true)),
        caps = paymentCapabilities(p, a);
      if (type === "supporting" ? !caps.canEdit : !caps.canConfirmPaid)
        throw new HttpError(403, "ไม่มีสิทธิ์แนบไฟล์ในสถานะนี้");
      const existing = await c.query(
        "SELECT id,payment_id,type,original_name,mime,size,uploaded_by,created_at FROM payment_attachments WHERE payment_id=$1 AND company_id=$2 AND type=$3 AND uploaded_by=$4 AND sha256=$5 ORDER BY created_at LIMIT 1",
        [id, a.company, type, a.id, file.sha256],
      );
      if (existing.rowCount)
        return { attachment: mapAttachment(existing.rows[0]) };
      const n = await c.query(
        "SELECT count(*)::int AS n FROM payment_attachments WHERE payment_id=$1 AND type=$2",
        [id, type],
      );
      if (n.rows[0].n >= 5)
        throw new HttpError(400, "แนบไฟล์ชนิดนี้ได้สูงสุด 5 ไฟล์ต่อรายการ");
      const r = await c.query(
        "INSERT INTO payment_attachments(id,payment_id,company_id,type,original_name,mime,size,sha256,content,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,payment_id,type,original_name,mime,size,uploaded_by,created_at",
        [
          randomUUID(),
          id,
          a.company,
          type,
          file.name,
          file.mime,
          file.size,
          file.sha256,
          file.bytes,
          a.id,
        ],
      );
      await this.event(c, a, id, "attachment-uploaded", p.version, {
        attachmentId: r.rows[0].id,
        type,
      });
      return { attachment: mapAttachment(r.rows[0]) };
    });
  }
  async download(a: Actor, id: string, fileId: string) {
    z.uuid().parse(fileId);
    return this.transaction(a, async (c) => {
      await this.row(c, a, id);
      const r = await c.query(
        "SELECT * FROM payment_attachments WHERE id=$1 AND payment_id=$2 AND company_id=$3",
        [fileId, id, a.company],
      );
      if (!r.rowCount) throw new HttpError(404, "ไม่พบไฟล์");
      return {
        attachment: mapAttachment(r.rows[0]),
        bytes: Buffer.from(r.rows[0].content),
      };
    });
  }
}
