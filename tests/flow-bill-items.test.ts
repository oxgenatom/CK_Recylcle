import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { payload, mockProducts, mockSuppliers } from "../lib/flowaccount/core";
import type { Snapshot } from "../lib/model";
register("../scripts/server-cli-loader.mjs", import.meta.url);
const { syncFlowBillItems, BillItemsSyncError } =
  await import("../lib/flowaccount/bill-items");
const documentId = "11111111-1111-4111-8111-111111111111";
const before: Snapshot = {
  supplierId: "101",
  supplier: mockSuppliers[0],
  buyer: "Test",
  date: "2026-12-26",
  reference: "ME-TEST-01",
  notes: "Original",
  warehouse: "",
  po: "",
  vatMode: "none",
  discount: "0",
  catalogEnvironment: "sandbox",
  items: [
    { productId: "201", product: mockProducts[0], quantity: "1", price: "100" },
  ],
};
const after: Snapshot = {
  ...before,
  items: [
    {
      productId: "202",
      product: mockProducts[1],
      quantity: "2.5",
      price: "12.3456",
    },
  ],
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
const target = {
  documentId,
  flowId: "123",
  flowNumber: "RI-TEST",
  before,
  after,
};
function server() {
  let data: any = {
    ...payload(before, documentId),
    documentId: 123,
    documentSerial: "RI-TEST",
    status: 1,
    statusString: "awaiting",
    totalWithoutVat: 100,
    remarks: "Unrelated notes\n[CK-BANK:keep]",
    internalNotes: "Preserve internal note",
    isDelete: false,
  };
  let mode = "success",
    puts = 0,
    failRead = false,
    gets = 0;
  const fetcher = async (url: any, init: any = {}) => {
    if (String(url).endsWith("/token"))
      return Response.json({
        access_token: "fake",
        token_type: "Bearer",
        expires_in: 3600,
      });
    assert.equal(String(url), env.FLOW_BASE_URL + "/purchases/123");
    if (init.method !== "PUT") {
      gets++;
      if (failRead) throw Error("read timeout");
      if (mode === "concurrent" && gets === 2)
        data.remarks = "Changed concurrently";
      return Response.json({ status: true, data });
    }
    puts++;
    const update = JSON.parse(init.body);
    assert.equal(update.documentStructureType, "UpdateSimpleDocument");
    assert.equal(update.reference, before.reference);
    assert.equal(
      update.externalDocumentId,
      payload(before, documentId).externalDocumentId,
    );
    assert.equal(update.remarks, "Unrelated notes\n[CK-BANK:keep]");
    assert.equal(update.internalNotes, "Preserve internal note");
    if (mode === "reject") return Response.json({}, { status: 400 });
    if (mode !== "timeout-before")
      data = {
        ...data,
        ...update,
        totalWithoutVat: update.grandTotal - update.vatAmount,
      };
    if (mode === "mismatch") data.items[0].pricePerUnit++;
    if (mode === "readback-timeout") failRead = true;
    if (mode.startsWith("timeout")) throw Error("timeout");
    return Response.json({ status: true });
  };
  return {
    fetcher: fetcher as typeof fetch,
    get data() {
      return data;
    },
    get puts() {
      return puts;
    },
    set mode(value: string) {
      mode = value;
    },
    recover() {
      failRead = false;
      mode = "success";
    },
  };
}

test("updates only the same receiving bill's items and totals while preserving unrelated fields", async () => {
  const s = server();
  let checkpoint: any;
  const result = await syncFlowBillItems(target, env, {
    fetcher: s.fetcher,
    beforeRequest: async () => {},
    beforeWrite: async (c) => {
      checkpoint = c;
      assert.equal(s.puts, 0);
    },
  });
  assert.equal(result.kind, "synced");
  assert.equal(s.puts, 1);
  assert.equal(s.data.items[0].id, Number(mockProducts[1].id));
  assert.equal(s.data.items[0].quantity, 2.5);
  assert.equal(s.data.grandTotal, 30.86);
  assert.equal(s.data.documentSerial, "RI-TEST");
  assert.equal(s.data.documentId, 123);
  assert.notEqual(checkpoint.beforeGuard, checkpoint.afterGuard);
});

test("timeouts recover by reading the exact checkpoint; already-applied changes never issue a second PUT", async () => {
  for (const mode of [
    "timeout-applied",
    "readback-timeout",
    "timeout-before",
  ]) {
    const s = server();
    s.mode = mode;
    let checkpoint: any;
    const hooks = {
      fetcher: s.fetcher,
      beforeRequest: async () => {},
      beforeWrite: async (c: any) => {
        checkpoint = c;
      },
    };
    if (mode === "timeout-applied") await syncFlowBillItems(target, env, hooks);
    else
      await assert.rejects(
        syncFlowBillItems(target, env, hooks),
        (e) => e instanceof BillItemsSyncError && e.uncertain,
      );
    s.recover();
    await syncFlowBillItems({ ...target, recovery: checkpoint }, env, hooks);
    assert.equal(s.puts, mode === "timeout-before" ? 2 : 1);
    assert.equal(s.data.grandTotal, 30.86);
  }
});

test("paid, cancelled, deleted, drifted and unsupported bills never receive an update", async () => {
  for (const patch of [
    { status: 3, statusString: "paid" },
    { status: 5, statusString: "void" },
    { isDelete: true },
    { documentSerial: "OTHER" },
    { reference: "OTHER" },
    { grandTotal: 99 },
    { subTotal: 99 },
    { documentDeductionAmount: 1 },
    { isManualVat: true },
  ]) {
    const s = server();
    Object.assign(s.data, patch);
    await assert.rejects(
      syncFlowBillItems(target, env, {
        fetcher: s.fetcher,
        beforeRequest: async () => {},
        beforeWrite: async () => {},
      }),
    );
    assert.equal(s.puts, 0);
  }
  const s = server();
  s.mode = "concurrent";
  await assert.rejects(
    syncFlowBillItems(target, env, {
      fetcher: s.fetcher,
      beforeRequest: async () => {},
      beforeWrite: async () => {},
    }),
    /ระหว่างดำเนินการ/,
  );
  assert.equal(s.puts, 0);
});

test("rejections remain editable, readback mismatches remain uncertain, and ambiguous recovery never overwrites a third-party change", async () => {
  for (const mode of ["reject", "mismatch"]) {
    const s = server();
    s.mode = mode;
    let checkpoint: any;
    const hooks = {
      fetcher: s.fetcher,
      beforeRequest: async () => {},
      beforeWrite: async (c: any) => {
        checkpoint = c;
      },
    };
    await assert.rejects(
      syncFlowBillItems(target, env, hooks),
      (e) =>
        e instanceof BillItemsSyncError &&
        e.uncertain === (mode === "mismatch"),
    );
    if (mode === "mismatch") {
      s.recover();
      await assert.rejects(
        syncFlowBillItems({ ...target, recovery: checkpoint }, env, hooks),
        (e) => e instanceof BillItemsSyncError && e.uncertain,
      );
      assert.equal(s.puts, 1);
    }
  }
});

test("VAT and discount are recalculated using the original bill policy", async () => {
  for (const vatMode of ["exclusive", "inclusive"] as const) {
    const original = { ...before, vatMode, discount: "5" };
    const changed = {
      ...original,
      items: [{ ...original.items[0], quantity: "2", price: "107" }],
    };
    const s = server();
    Object.assign(s.data, payload(original, documentId), {
      remarks: "Unrelated notes\n[CK-BANK:keep]",
    });
    s.data.totalWithoutVat = s.data.grandTotal - s.data.vatAmount;
    await syncFlowBillItems(
      { ...target, before: original, after: changed },
      env,
      {
        fetcher: s.fetcher,
        beforeRequest: async () => {},
        beforeWrite: async () => {},
      },
    );
    assert.equal(s.data.grandTotal, payload(changed, documentId).grandTotal);
    assert.equal(s.data.vatAmount, payload(changed, documentId).vatAmount);
    assert.equal(s.data.discountAmount, 5);
  }
});
