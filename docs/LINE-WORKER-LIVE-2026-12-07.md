# LINE worker production activation

วันที่ 7 ธันวาคม 2569 (Asia/Bangkok)

## Deployment

- Railway project CK Recycle: `1bf84b6f-c281-4e91-b6f1-d76bfa135e80`
- Environment production: `b95e0251-76a8-44f3-94a2-5b276e6d9e52`
- New service `ck-recycle-line-worker`: `6c23427a-3fbc-4f36-9e70-d5619283ec20`
- Deployment `ee864dc1-28f3-44f1-8afb-1b893f4124e9`: SUCCESS, stopped=false. Runtime logs show worker polling successfully.
- Source copied from exact live source commit `53baa836ade359d42b11920b49f98f8c4ca8faf1` into `D:/work/ck-line-worker`, dedicated Dockerfile starts worker:payments.
- Existing accounting worker deployment `9ee8b1ee-28df-406b-ac66-52df07c610df` remains SUCCESS and online; no configuration changed on it.
- User explicitly approved production database/TLS/encryption-key configuration on this new Railway service. Secret values are not included in this document or source.
- Web flag PAYMENT_LINE_WORKER_ENABLED=true. Redeployed exact current web deployment using deploymentId, withLatestCommit=false. Alias now points to `dpl_FrENC7PaJWZprFroDfwN9mNi7eC6`, READY; source unchanged.
- Selected verified group enabled after verifying a single candidate matches the previously approved group and no queued/retry/sending items existed.

## Live verification

- Stored token: bot info HTTP200, displayName Ck recycle bot.
- Webhook endpoint matches https://ck-recycle.vercel.app/api/line/webhook and active=true.
- Payment-specific automated suite: 13 passed, 0 failed.
- Live account/static asset smoke passed; LINE tab, token/secret fields and original receipt draft-delete CSS remain present. Encryption key absent from public assets.
- Created standalone TEST ONLY payment `PAY-00000001`, ID `41a295f6-fa74-4ba1-9453-b9bf1e7918f0`, amount0.01, dummy account, explicit Thai recipient warning not to transfer money. No source receipt/FlowAccount link and no bank transfer.
- Used existing active admin membership and the production PaymentService with its membership/version/idempotency/file checks; did not change users or reset passwords.
- Submitted: pending, outbox submitted accepted by LINE on attempt1, processed by remote Railway worker.
- Attached clearly named TEST-ONLY-NO-REAL-TRANSFER.pdf test artifact and confirmed via the same PaymentService used by the web action: paid. Artifact is synthetic, not bank evidence.
- Paid notification accepted by LINE on attempt1. Both events remain in audit/outbox and the test payment remains clearly identified in payment history; no deletion of audit records.

## Limits and operation

LINE accepted is API acceptance, not proof of delivery/read. A physical tap from LINE in-app browser with the user's admin session has not been performed. Confirmation URI opens authenticated web detail; admin attaches slip, checks acknowledgement, then confirms. GET never changes payment status. Already paid items cannot be confirmed again.

Worker polls every5 seconds. Monitor Railway service/deployment and logs plus payment_outbox failed/retry states. Restart policy is platform managed; dedicated alerting has not been configured by this task. Credentials remain encrypted in database; web and worker share the same key. Do not rotate key without re-encryption plan. Future worker releases must include payment modules from current live source and must not deploy old snapshots or change accounting worker.

To stop future notifications: disable group sending in account LINE settings first; stop the dedicated Railway LINE service if needed. Do not remove production database or encryption key. Existing accepted messages cannot be recalled.
