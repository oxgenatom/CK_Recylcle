import nextEnv from "@next/env";
import { register } from "node:module";
nextEnv.loadEnvConfig(process.cwd());
register("./server-cli-loader.mjs", import.meta.url);
if (!process.env.APP_COMPANY_ID) throw new Error("APP_COMPANY_ID is required");
const { db } = await import("../lib/db");
const { verifyRuntimeTarget } = await import("../lib/staging");
const { runPaymentLineBatch } = await import("../lib/payments/line-worker");
const { runDailySummaryBatch } = await import("../lib/payments/summary-worker");
const { runAutomaticPaymentCreation } =
  await import("../lib/payments/automatic-creation");
const { runFlowSlipBatch } = await import("../lib/payments/flow-slip-worker");
const { multiTenantEnabled }=await import('../lib/tenancy-config');
let nextSummaryAt = 0;
let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});
try {
  // Match web/auth and the existing submission worker: validate the configured DB before any queue mutation.
  await verifyRuntimeTarget(db());
  do {
    const companies=multiTenantEnabled()?(await db().query("SELECT c.id FROM companies c JOIN tenants t ON t.id=c.tenant_id WHERE c.status='active' AND t.status='active' ORDER BY c.id")).rows.map(c=>c.id):[process.env.APP_COMPANY_ID];
    const summaryDue=Date.now()>=nextSummaryAt;
    for(const company of companies) {
    const env={...process.env,APP_COMPANY_ID:company,CK_LEGACY_COMPANY_ID:process.env.APP_COMPANY_ID};
    const creation = await runAutomaticPaymentCreation(db(),{env});
    if (creation.processed)
      console.log(JSON.stringify({ automaticPayments: creation }));
    let result = { processed: 0, disabled: true };
    try {
      result = await runPaymentLineBatch(db(),{env});
    } catch {
      console.error("payment_line_batch_failed");
    }
    console.log(
      JSON.stringify({
        processed: result.processed,
        disabled: result.disabled,
      }),
    );
    if (summaryDue) {

      try {
        const summary = await runDailySummaryBatch(db(),{env});
        if (summary.processed)
          console.log(JSON.stringify({ summaryProcessed: summary.processed }));
      } catch {
        console.error("daily_summary_batch_failed");
      }
    }
    try {
      const slips = await runFlowSlipBatch(db(),{env});
      if (slips.processed)
        console.log(JSON.stringify({ flowSlipsProcessed: slips.processed }));
    } catch {
      console.error("flow_slip_batch_failed");
    }
    }
    if(summaryDue)nextSummaryAt=Date.now()+15_000;
    if (process.argv.includes("--once")) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  } while (!stopping);
} finally {
  await db().end();
}
