import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomUUID } from "node:crypto";
import type { Snapshot } from "../lib/model";
import { payload } from "../lib/flowaccount/core";
register("../scripts/server-cli-loader.mjs", import.meta.url);
const {
  billBankRemarks,
  billUpdatePayload,
  syncFlowBillBankNote,
  BillBankSyncError,
} = await import("../lib/flowaccount/payment-bank-note");
const documentId = "11111111-1111-4111-8111-111111111111";
const supplier = {
  id: "101",
  name: "Supplier",
  address: "Address",
  taxId: "",
  branch: "",
  branchCode: "",
  group: 1,
  zip: "",
};
const product = {
  id: "201",
  masterId: "201",
  unitId: "1",
  name: "Product",
  code: "P",
  unit: "kg",
  price: "100.10",
  type: 1,
  vatType: 0,
};
const body = {
  supplierId: "101",
  supplier,
  buyer: "Buyer",
  date: "2026-12-22",
  reference: "CK-TEST",
  notes: "หมายเหตุเดิม",
  warehouse: "",
  po: "",
  vatMode: "none",
  discount: "0",
  items: [{ productId: "201", product, quantity: "1", price: "100.10" }],
} as Snapshot;
const bank = {
  recipientName: "บัญชีใหม่",
  bankName: "ธนาคารกสิกรไทย",
  accountNumber: "0012345678",
};
const env = {
  FLOW_MODE: "live",
  FLOW_ENVIRONMENT: "sandbox",
  FLOW_BASE_URL: "https://openapi.flowaccount.com/test",
  FLOW_API_APPROVED: "true",
  FLOW_SANDBOX_WRITE_APPROVED: "true",
  FLOW_CLIENT_ID: "test-client",
  FLOW_CLIENT_SECRET: "test-secret",
};
const fixture = () => ({
  ...payload(body, documentId),
  documentId: 123,
  documentSerial: "RI-TEST",
  status: 1,
  statusString: "awaiting",
  totalWithoutVat: 100.1,
  isDelete: false,
});
function server() {
  let data: any = fixture(),
    putMode = "normal",
    getFailure = false;
  const calls: { url: string; method: string; body?: any }[] = [];
  const fetcher = async (url: any, init: any = {}) => {
    const method = init.method || "GET",
      text = String(url);
    calls.push({
      url: text,
      method,
      body: init.body && method === "PUT" ? JSON.parse(init.body) : undefined,
    });
    if (text.endsWith("/token"))
      return new Response(
        JSON.stringify({
          access_token: "fake",
          token_type: "Bearer",
          expires_in: 3600,
        }),
      );
    assert.ok(text.endsWith("/purchases/123"));
    if (method === "GET") {
      if (getFailure) throw Error("read timeout");
      return new Response(JSON.stringify({ status: true, data }));
    }
    assert.equal(method, "PUT");
    if (putMode === "reject") return new Response("{}", { status: 400 });
    if (putMode !== "timeout-before")
      data = { ...data, ...JSON.parse(init.body) };
    if (putMode === "timeout-applied") throw Error("write timeout");
    if (putMode === "timeout-before") throw Error("write timeout");
    if (putMode === "readback-timeout") getFailure = true;
    return new Response(
      JSON.stringify({
        status: true,
        data: { documentId: 123, documentSerial: "RI-TEST" },
      }),
    );
  };
  return {
    fetcher: fetcher as typeof fetch,
    calls,
    get data() {
      return data;
    },
    set data(value: any) {
      data = value;
    },
    set mode(value: string) {
      putMode = value;
    },
    set readFailure(value: boolean) {
      getFailure = value;
    },
  };
}
test("bill-only bank note preserves user remarks, replaces its own block and rejects malformed markers", () => {
  const note = billBankRemarks("Original\n", documentId, bank);
  assert.ok(note.startsWith("Original\n\n\n"));
  assert.equal(billBankRemarks(note, documentId, bank), note);
  const changed = billBankRemarks(note, documentId, {
    ...bank,
    accountNumber: "0099999999",
  });
  assert.ok(!changed.includes(bank.accountNumber));
  assert.equal(changed.split("ข้อมูลบัญชีสำหรับบิลนี้").length, 2);
  assert.throws(
    () =>
      billBankRemarks("[CK-BANK:" + documentId + "]broken", documentId, bank),
    BillBankSyncError,
  );
  assert.throws(
    () =>
      billBankRemarks("", documentId, {
        ...bank,
        recipientName: "name\nspoof",
      }),
    BillBankSyncError,
  );
  const other = billBankRemarks("Other", randomUUID(), bank);
  assert.ok(billBankRemarks(other, documentId, bank).startsWith(other));
});
test("Flow bill PUT changes only remarks, preserves financial/contact data and verifies readback", async () => {
  const s = server();
  let checkpoint: any;
  await syncFlowBillBankNote(
    { documentId, flowId: "123", flowNumber: "RI-TEST", body, bank },
    env,
    {
      fetcher: s.fetcher,
      beforeRequest: async () => {},
      beforeWrite: async (c) => {
        checkpoint = c;
      },
    },
  );
  const writes = s.calls.filter((c) => c.method === "PUT");
  assert.equal(writes.length, 1);
  assert.ok(checkpoint.guard && checkpoint.originalRemarks === body.notes);
  const update = writes[0].body;
  assert.equal(update.documentStructureType, "UpdateSimpleDocument");
  for (const key of [
    "subTotal",
    "grandTotal",
    "vatAmount",
    "contactId",
    "contactName",
    "salesName",
    "reference",
    "publishedOn",
    "dueDate",
  ])
    assert.deepEqual(update[key], (fixture() as any)[key]);
  assert.deepEqual(update.items, billUpdatePayload(fixture(), "").items);
  assert.ok(
    s.data.remarks.includes(bank.recipientName) &&
      s.data.remarks.includes(bank.bankName) &&
      s.data.remarks.includes(bank.accountNumber),
  );
  assert.equal(s.data.status, 1);
  assert.ok(s.calls.every((c) => !c.url.includes("/contacts")));
});
test("mismatched, changed or approved source bills and a revoked write claim never cause PUT", async () => {
  for (const patch of [
    { status: 2, statusString: "approved" },
    { grandTotal: 999 },
    { externalDocumentId: "other" },
    { items: [] },
  ]) {
    const s = server();
    s.data = { ...s.data, ...patch };
    await assert.rejects(
      syncFlowBillBankNote(
        { documentId, flowId: "123", flowNumber: "RI-TEST", body, bank },
        env,
        {
          fetcher: s.fetcher,
          beforeRequest: async () => {},
          beforeWrite: async () => {},
        },
      ),
    );
    assert.equal(s.calls.filter((c) => c.method === "PUT").length, 0);
  }
  const s = server();
  await assert.rejects(
    syncFlowBillBankNote(
      { documentId, flowId: "123", flowNumber: "RI-TEST", body, bank },
      env,
      {
        fetcher: s.fetcher,
        beforeRequest: async () => {},
        beforeWrite: async () => {
          throw Error("revoked");
        },
      },
    ),
    /revoked/,
  );
  assert.equal(s.calls.filter((c) => c.method === "PUT").length, 0);
});
test("live API string flags and amounts become typed update fields without changing their values", async () => {
  const data: any = fixture();
  for (const key of [
    "subTotal",
    "grandTotal",
    "vatAmount",
    "discountAmount",
    "totalAfterDiscount",
  ])
    data[key] = String(data[key]);
  data.isVat = "false";
  data.isVatInclusive = "false";
  data.items = data.items.map((item: any) => ({
    ...item,
    type: String(item.type),
    quantity: String(item.quantity),
    pricePerUnit: String(item.pricePerUnit),
    total: String(item.total),
    discountAmount: "0.00000000",
    withHeldPerItem: "0.00000000",
    withHeldPerItemValue: "0.00000000",
  }));
  const update = billUpdatePayload(data, "new note");
  assert.equal(update.isVat, false);
  assert.equal(update.isVatInclusive, false);
  assert.equal(update.grandTotal, 100.1);
  assert.equal(update.items[0].quantity, 1);
  const s = server();
  s.data = data;
  await syncFlowBillBankNote(
    { documentId, flowId: "123", flowNumber: "RI-TEST", body, bank },
    env,
    {
      fetcher: s.fetcher,
      beforeRequest: async () => {},
      beforeWrite: async () => {},
    },
  );
  assert.equal(s.calls.filter((c) => c.method === "PUT").length, 1);
});
test("timeouts reconcile by reading the same bill and never duplicate its bank note", async () => {
  const s = server();
  let checkpoint: any;
  s.mode = "readback-timeout";
  const target = {
    documentId,
    flowId: "123",
    flowNumber: "RI-TEST",
    body,
    bank,
  };
  const hooks = {
    fetcher: s.fetcher,
    beforeRequest: async () => {},
    beforeWrite: async (c: any) => {
      checkpoint = c;
    },
  };
  await assert.rejects(
    syncFlowBillBankNote(target, env, hooks),
    (e: any) => e.uncertain === true,
  );
  assert.equal(s.calls.filter((c) => c.method === "PUT").length, 1);
  s.readFailure = false;
  s.mode = "normal";
  await syncFlowBillBankNote({ ...target, recovery: checkpoint }, env, hooks);
  assert.equal(s.calls.filter((c) => c.method === "PUT").length, 1);
  assert.equal(s.data.remarks.split("ข้อมูลบัญชีสำหรับบิลนี้").length, 2);
  const applied = server();
  applied.mode = "timeout-applied";
  await syncFlowBillBankNote(target, env, {
    ...hooks,
    fetcher: applied.fetcher,
  });
  assert.equal(applied.calls.filter((c) => c.method === "PUT").length, 1);
  const rejected = server();
  rejected.mode = "reject";
  await assert.rejects(
    syncFlowBillBankNote(target, env, { ...hooks, fetcher: rejected.fetcher }),
    (e: any) => e.uncertain === false,
  );
});
