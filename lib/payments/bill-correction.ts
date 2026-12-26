import "server-only";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import Decimal from "decimal.js";
import { db } from "../db";
import { HttpError } from "../http-error";
import { activeMemberships } from "../tenancy-config";
import { loadCompanyFlowScope } from "../flowaccount/company-scope";
import { loadCompanyFlowEnvironment } from "../company-flow";
import { purchaseConnectionKey } from "../flowaccount/document-status";
import { submissionConfig } from "../flowaccount/config";
import { reserve } from "../flowaccount/budget";
import {
  syncFlowBillItems,
  BillItemsSyncError,
} from "../flowaccount/bill-items";
import { calculate } from "../money";
import { draftSchema, type Actor, type Snapshot, type Product } from "../model";
import {
  billCorrectionInput,
  billCorrectionLocks,
  billCorrectionBusy,
  billCorrectionPending,
  canCorrectReturnedBill,
  type BillCorrectionView,
} from "./bill-correction-model";

type Row = Record<string, any>;
type Client = Pick<PoolClient, "query">;
type Context = {
  c: Client;
  p: Row;
  d: Row;
  scope: { mode: string; environment: string };
};
const bankLocked = (p: Row) =>
  ["preparing", "sending", "uncertain"].includes(
    p.source_snapshot?.flowBillBankSync?.state,
  );

export class BillCorrectionService {
  constructor(
    private pool: Pool = db(),
    private sync: typeof syncFlowBillItems = syncFlowBillItems,
  ) {}

  private async transaction<T>(
    a: Actor,
    id: string,
    run: (ctx: Context) => Promise<T>,
  ): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT id FROM companies WHERE id=$1 FOR SHARE", [
        a.company,
      ]);
      const member = await c.query(
        `SELECT role FROM ${activeMemberships()} WHERE company_id=$1 AND identity=$2 AND active=true FOR SHARE`,
        [a.company, a.id],
      );
      if (member.rows[0]?.role !== a.role)
        throw new HttpError(
          403,
          "สิทธิ์ผู้ใช้เปลี่ยนแล้ว กรุณาเข้าสู่ระบบใหม่",
        );
      const env = await loadCompanyFlowScope(a.company, process.env, c);
      const scope = {
        mode: env.FLOW_MODE === "live" ? "live" : "mock",
        environment:
          env.FLOW_MODE === "live" ? env.FLOW_ENVIRONMENT || "sandbox" : "mock",
      };
      const found = (
        await c.query(
          "SELECT * FROM payment_requests WHERE id=$1 AND company_id=$2 AND mode=$3 AND environment=$4 AND ($5 OR created_by=$6)",
          [
            id,
            a.company,
            scope.mode,
            scope.environment,
            a.role === "admin",
            a.id,
          ],
        )
      ).rows[0];
      if (!found) throw new HttpError(404, "ไม่พบคำขอจ่ายหรือไม่มีสิทธิ์");
      // Every financial path locks the receipt before its payment.
      const d = found.source_document_id
        ? (
            await c.query(
              "SELECT * FROM receiving_documents WHERE id=$1 AND company_id=$2 AND mode=$3 AND COALESCE(body->>'catalogEnvironment',CASE WHEN mode='mock' THEN 'mock' ELSE 'sandbox' END)=$4 FOR UPDATE",
              [
                found.source_document_id,
                a.company,
                scope.mode,
                scope.environment,
              ],
            )
          ).rows[0]
        : null;
      const p = (
        await c.query("SELECT * FROM payment_requests WHERE id=$1 FOR UPDATE", [
          id,
        ])
      ).rows[0];
      const result = await run({ c, p, d, scope });
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }

  private eligible(
    a: Actor,
    p: Row,
    d: Row,
    version?: number,
    acceptStatusRefresh = false,
  ) {
    if (!canCorrectReturnedBill(p, a))
      throw new HttpError(
        403,
        "แก้บิลได้เฉพาะคำขอที่ส่งกลับแก้ไข โดยเจ้าของคำขอหรือแอดมินของบริษัท",
      );
    if (version !== undefined && p.version !== version)
      throw new HttpError(409, "รายการเปลี่ยนแล้ว กรุณาเปิดใหม่");
    if (
      !d ||
      d.status !== "synced" ||
      !d.flow_id ||
      !d.flow_number ||
      ![null, undefined, "active"].includes(d.flow_document_status)
    )
      throw new HttpError(409, "ต้องเป็นบิลที่ส่งสำเร็จและยังไม่ยกเลิกหรือลบ");
    if (
      (!acceptStatusRefresh && p.source_document_version !== d.version) ||
      !new Decimal(p.amount).eq(d.total)
    )
      throw new HttpError(
        409,
        "บิลต้นทางเปลี่ยนแล้ว กรุณาตรวจข้อมูลล่าสุดก่อนแก้ไข",
      );
    if (bankLocked(p))
      throw new HttpError(
        409,
        "กำลังตรวจผลแก้บัญชีใน FlowAccount กรุณาตรวจสอบให้เสร็จก่อนแก้สินค้า",
      );
  }

  private async products(
    c: Client,
    company: string,
    scope: Context["scope"],
    body: Snapshot,
  ): Promise<Product[]> {
    const cached = (
      await c.query(
        "SELECT data FROM master_cache WHERE company_id=$1 AND mode=$2 AND kind=$3",
        [
          company,
          scope.mode,
          scope.mode === "mock" ? "catalog" : "catalog:" + scope.environment,
        ],
      )
    ).rows[0]?.data;
    // Old products remain editable even when no longer present in the current catalog.
    return [
      ...new Map<string, Product>(
        [...body.items.map((i) => i.product), ...(cached?.products || [])].map(
          (p: Product) => [p.id, p],
        ),
      ).values(),
    ];
  }

  async view(a: Actor, id: string): Promise<BillCorrectionView | null> {
    return this.transaction(a, id, async ({ c, p, d, scope }) => {
      if (!d || !Array.isArray(d.body.items)) return null;
      let canEdit = true;
      try {
        this.eligible(a, p, d, undefined, true);
      } catch {
        canEdit = false;
      }
      if (billCorrectionLocks(p)) canEdit = false;
      const correction = p.source_snapshot?.billCorrection;
      const body =
        correction && correction.state !== "synced" ? correction.after : d.body;
      return {
        reference: d.body.reference,
        flowNumber: d.flow_number,
        sourceVersion: d.version,
        items: body.items,
        products: await this.products(c, a.company, scope, d.body),
        vatMode: body.vatMode,
        discount: body.discount,
        totals: calculate(body),
        originalTotals: calculate(d.body),
        reason: correction?.reason || "",
        state: correction?.state || "none",
        canEdit,
      };
    });
  }

  async stage(a: Actor, id: string, raw: unknown) {
    const input = billCorrectionInput.parse(raw);
    return this.transaction(a, id, async ({ c, p, d, scope }) => {
      this.eligible(a, p, d, input.version, true);
      if (billCorrectionLocks(p))
        throw new HttpError(
          409,
          "กำลังตรวจผลแก้บิล FlowAccount กรุณาส่งคำขออีกครั้งเพื่อตรวจสอบ",
        );
      if (d.version !== input.sourceVersion)
        throw new HttpError(409, "บิลต้นทางเปลี่ยนแล้ว กรุณาเปิดใหม่");
      const products = await this.products(c, a.company, scope, d.body);
      const after: Snapshot = {
        ...d.body,
        items: input.items.map((item) => {
          const product = products.find((p) => p.id === item.productId);
          if (
            !product ||
            !/^[1-9]\d*$/.test(product.id) ||
            !product.unit ||
            ![1, 3, 5].includes(product.type)
          )
            throw new HttpError(
              400,
              "ไม่พบสินค้า/หน่วย กรุณาอัปเดตข้อมูลสินค้าจากหน้ารับสินค้า",
            );
          return { ...item, product };
        }),
      };
      draftSchema.parse(after);
      let totals;
      try {
        totals = calculate(after);
      } catch {
        throw new HttpError(400, "ยอดสินค้าไม่ถูกต้อง หรือส่วนลดเกินยอดสินค้า");
      }
      if (
        new Decimal(totals.total).lte(0) ||
        new Decimal(totals.total).gt("999999999999")
      )
        throw new HttpError(
          400,
          "ยอดสุทธิต้องมากกว่า 0 และไม่เกิน 999,999,999,999 บาท",
        );
      if (JSON.stringify(after.items) === JSON.stringify(d.body.items))
        throw new HttpError(400, "ยังไม่มีการแก้รายการสินค้า");
      let connectionKey = "mock";
      if (scope.mode === "live") {
        const env = await loadCompanyFlowEnvironment(a.company, process.env, c);
        submissionConfig(env);
        connectionKey = purchaseConnectionKey(env);
        if (d.flow_connection_key && d.flow_connection_key !== connectionKey)
          throw new HttpError(
            409,
            "การเชื่อมต่อ FlowAccount ของบิลเปลี่ยนแล้ว กรุณาตรวจสอบบิล",
          );
      }
      const correction = {
        state: "pending",
        sourceVersion: d.version,
        before: d.body,
        after,
        totals,
        reason: input.reason,
        connectionKey,
        updatedAt: new Date().toISOString(),
      };
      await c.query(
        "UPDATE payment_requests SET source_snapshot=jsonb_set(jsonb_set(COALESCE(source_snapshot,'{}'::jsonb),'{sourceVersion}',to_jsonb($3::int)),'{billCorrection}',$2::jsonb),source_document_version=$3,version=version+1,updated_at=now() WHERE id=$1",
        [id, JSON.stringify(correction), d.version],
      );
      await c.query(
        "INSERT INTO payment_events(payment_id,company_id,actor,action,version,detail) VALUES($1,$2,$3,'bill-items-staged',$4,$5)",
        [
          id,
          a.company,
          a.id,
          p.version + 1,
          JSON.stringify({
            reason: input.reason,
            oldTotal: String(d.total),
            newTotal: totals.total,
            before: d.body.items,
            after: after.items,
          }),
        ],
      );
      return { staged: true, total: totals.total };
    });
  }

  async discard(a: Actor, id: string, version: number) {
    return this.transaction(a, id, async ({ c, p, d }) => {
      this.eligible(a, p, d, version);
      if (billCorrectionLocks(p))
        throw new HttpError(
          409,
          "ยังยืนยันผล FlowAccount ไม่ได้ จึงยกเลิกการแก้บิลไม่ได้",
        );
      if (!billCorrectionPending(p))
        throw new HttpError(409, "ไม่มีรายการแก้บิลที่รอส่ง");
      await c.query(
        "UPDATE payment_requests SET source_snapshot=source_snapshot-'billCorrection',version=version+1,updated_at=now() WHERE id=$1",
        [id],
      );
      await c.query(
        "INSERT INTO payment_events(payment_id,company_id,actor,action,version) VALUES($1,$2,$3,'bill-items-discarded',$4)",
        [id, a.company, a.id, p.version + 1],
      );
      return { discarded: true };
    });
  }

  async apply(a: Actor, id: string, version: number) {
    const claim = await this.transaction(a, id, async ({ c, p, d, scope }) => {
      if (!billCorrectionPending(p)) return null;
      this.eligible(a, p, d, version);
      if (billCorrectionBusy(p))
        throw new HttpError(409, "กำลังแก้บิล FlowAccount กรุณารอสักครู่");
      const correction = p.source_snapshot.billCorrection;
      if (
        d.version !== correction.sourceVersion ||
        JSON.stringify(d.body) !== JSON.stringify(correction.before)
      )
        throw new HttpError(
          409,
          "บิลต้นทางเปลี่ยนหลังเตรียมแก้ไข กรุณาตรวจสอบบิล",
        );
      const env = await loadCompanyFlowEnvironment(a.company, process.env, c);
      if (scope.mode === "live") {
        submissionConfig(env);
        if (purchaseConnectionKey(env) !== correction.connectionKey)
          throw new HttpError(
            409,
            "การเชื่อมต่อ FlowAccount เปลี่ยนแล้ว กรุณาตรวจสอบบิล",
          );
      }
      const leaseToken = randomUUID();
      const next = {
        ...correction,
        state: "preparing",
        leaseToken,
        leaseUntil: new Date(Date.now() + 120000).toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await c.query(
        "UPDATE payment_requests SET source_snapshot=jsonb_set(source_snapshot,'{billCorrection}',$2::jsonb) WHERE id=$1",
        [id, JSON.stringify(next)],
      );
      return {
        correction: next,
        env,
        scope,
        target: {
          documentId: d.id,
          flowId: String(d.flow_id),
          flowNumber: d.flow_number,
          before: correction.before,
          after: correction.after,
          recovery: correction.checkpoint,
        },
      };
    });
    if (!claim) return;
    let writeStarted = !!claim.correction.checkpoint;
    const update = async (state: string, checkpoint?: unknown, code?: string) =>
      this.transaction(a, id, async ({ c, p, d, scope }) => {
        this.eligible(a, p, d, version);
        const correction = p.source_snapshot?.billCorrection;
        if (
          correction?.leaseToken !== claim.correction.leaseToken ||
          d.version !== correction.sourceVersion ||
          scope.environment !== claim.scope.environment ||
          JSON.stringify(d.body) !== JSON.stringify(claim.target.before)
        )
          throw new HttpError(
            409,
            "ข้อมูลเปลี่ยนระหว่างแก้บิล กรุณาตรวจสอบใหม่",
          );
        if (state === "sending") {
          if (Date.parse(correction.leaseUntil) <= Date.now())
            throw new HttpError(409, "คำขอหมดเวลา กรุณาส่งใหม่เพื่อตรวจสอบ");
          const env = await loadCompanyFlowEnvironment(
            a.company,
            process.env,
            c,
          );
          if (scope.mode === "live") {
            submissionConfig(env);
            if (purchaseConnectionKey(env) !== correction.connectionKey)
              throw new HttpError(
                409,
                "การเชื่อมต่อ FlowAccount เปลี่ยนก่อนแก้บิล",
              );
          }
        }
        const next = {
          ...correction,
          state,
          ...(checkpoint ? { checkpoint } : {}),
          code: code || null,
          updatedAt: new Date().toISOString(),
          ...(state !== "sending" ? { leaseUntil: null } : {}),
        };
        if (state === "synced") {
          const totals = calculate(correction.after);
          const changed = (
            await c.query(
              "UPDATE receiving_documents SET body=$1,totals=$2,subtotal=$3,vat=$4,total=$5,version=version+1,updated_at=now(),updated_by=$6,flow_checked_at=now(),flow_status_name='awaiting' WHERE id=$7 AND company_id=$8 AND version=$9 RETURNING version",
              [
                JSON.stringify(correction.after),
                JSON.stringify(totals),
                totals.subtotal,
                totals.vat,
                totals.total,
                a.id,
                d.id,
                a.company,
                d.version,
              ],
            )
          ).rows[0];
          if (!changed) throw new HttpError(409, "บิลเปลี่ยนระหว่างบันทึกผล");
          const snapshot = {
            ...p.source_snapshot,
            amount: totals.total,
            sourceVersion: changed.version,
            billCorrection: {
              ...next,
              syncedAt: new Date().toISOString(),
              syncedPaymentVersion: p.version,
            },
          };
          await c.query(
            "UPDATE payment_requests SET amount=$2,source_document_version=$3,source_snapshot=$4,updated_at=now() WHERE id=$1",
            [id, totals.total, changed.version, JSON.stringify(snapshot)],
          );
          const detail = JSON.stringify({
            sourceDocumentId: d.id,
            flowNumber: d.flow_number,
            reason: correction.reason,
            before: correction.before,
            after: correction.after,
            oldTotal: String(d.total),
            newTotal: totals.total,
          });
          await c.query(
            "INSERT INTO audit_events(document_id,actor,action,detail) VALUES($1,$2,'bill_items_corrected',$3)",
            [d.id, a.id, detail],
          );
          await c.query(
            "INSERT INTO payment_events(payment_id,company_id,actor,action,version,detail) VALUES($1,$2,$3,'bill-items-synced',$4,$5)",
            [id, a.company, a.id, p.version, detail],
          );
        } else {
          await c.query(
            "UPDATE payment_requests SET source_snapshot=jsonb_set(source_snapshot,'{billCorrection}',$2::jsonb),updated_at=now() WHERE id=$1",
            [id, JSON.stringify(next)],
          );
        }
      });
    try {
      if (claim.scope.mode === "live")
        await this.sync(claim.target, claim.env, {
          beforeRequest: () => reserve(a.company),
          beforeWrite: async (checkpoint) => {
            await update("sending", checkpoint);
            writeStarted = true;
          },
        });
      await update("synced");
    } catch (e) {
      const uncertain =
        e instanceof BillItemsSyncError ? e.uncertain : writeStarted;
      try {
        await update(
          uncertain ? "uncertain" : "failed",
          undefined,
          e instanceof BillItemsSyncError ? e.code : "bill_correction_failed",
        );
      } catch {
        /* Keep durable checkpoint if permission or scope changed. */
      }
      if (e instanceof HttpError) throw e;
      throw new HttpError(
        502,
        e instanceof BillItemsSyncError
          ? e.message
          : "ยังยืนยันผลแก้บิลไม่ได้ กรุณากดส่งคำขออีกครั้งเพื่อตรวจสอบ",
      );
    }
  }
}
