# FlowAccount status checks — 21 October 2026

Owner requested receipt/day status checks, exclusion of cancelled/deleted receipts from reports, testing, and deployment to the existing website.

## Behavior

- `POST /api/receipts/{id}/refresh-status` reads only the saved Flow ID in the receipt's company/environment. It requires login, JSON, matching Origin and document version; active membership is rechecked before persisting. Checking does not require permission to create accounting documents.
- The application only reads FlowAccount. It does not expose accounting cancellation/deletion endpoints. Cancel/delete in FlowAccount first, then use the receipt button or the daily-report button. Each successful check is persisted with timestamp and audit actor.
- `flow_document_status` records active/cancelled/deleted independently from submission status. The receipt remains permanently submitted, immutable and protected from duplicate submission. Original amounts/items and history are retained.
- The daily report excludes cancelled/deleted receipts from overall/synced/status money totals, product amounts, quantities and supplier counts. Excluded rows and document counts remain visible, with zero counted amount and the original amount identified separately. Printing also identifies excluded receipts. A later positive active read restores the contribution.
- An expired session, revoked membership, mismatched ID/serial/external ID, stale version, unknown status, malformed response, timeout, 401/403/429/5xx or a bare 404 does not change a receipt or its report contribution. Hard-not-found code 190000 additionally requires a previously verified connection fingerprint. Positive deleted tombstones can verify legacy receipts directly.
- Daily checks run sequentially and show completed/failed counts. Rate limits stop further checking; already verified changes are retained. Failed/unchecked receipts keep their previous state. Report totals reflect the last successful checks, not an automatic background sync.

## Actual Sandbox acceptance

The existing explicitly marked test receipt **RI2026100012 / Flow ID 156105** was reused; no new receipt or master was created.

1. Read exact identity, check active and bind its connection.
2. Set this test receipt to void in Sandbox. Application refresh persisted cancelled; report total and synced total decreased by **10.49**.
3. Return the test receipt to awaiting. Application refresh persisted active; report totals returned to baseline.
4. Delete the same test receipt. The API returned HTTP 200/status true, with a document list containing the exact original ID, serial and external ID. Its status remained `awaiting`, but **`isDelete=true`**. Application refresh now prioritizes this positive deletion flag and report totals decrease by **10.49**.
5. Receipt/history and the one original submission attempt remain. Duplicate send remains blocked. No Production accounting mutation occurred.

Private durable evidence: `.local/sandbox-status-uat-journal.json`. Test mutations are journaled before execution and are never repeated automatically after an ambiguous result.

Official endpoint contract: https://developers.flowaccount.com/api-reference/ — Receiving Inventory GET `/purchases/{id}` and the Sandbox-only test status/delete operations. The `isDelete` behavior above was verified against the actual Sandbox response, rather than inferred from its old status string.

## Validation

- 49 unit/service tests, including positive deletion tombstones, cancellation/restoration, duplicate protection, identity/environment isolation, stale/concurrent requests, membership revocation and error cases preserving totals.
- Mobile and tablet E2E checks for receipt and daily status buttons, report quantities/totals/history, Origin/schema guards, print rendering and no resend controls. Existing supplier/no-VAT/send/report checks also passed.
- Nine migrations applied in a fresh test database and repeated idempotently. Migration 009 only adds nullable status metadata; no existing receipt/amount is rewritten.

## Production deployment and initial refresh

- Applied migration 009 to the separately verified Production application database with verified TLS; existing documents retained. FlowAccount configuration remains Sandbox and real Production accounting submission remains disabled.
- Deployment `dpl_8eDWw9zidujknFTzD33u1RJxfnas` (`ck-recycle-6d606hqe9-oxygenatoms-projects.vercel.app`) was built Ready, checked for homepage 200/protected report 401, and promoted to https://ck-recycle.vercel.app on 21 October 2026 at approximately 23:36 Asia/Bangkok.
- Post-release browser checks confirmed the new status button/exclusion code, no-VAT default, buyer and print code on the canonical domain. Private APIs still require login; configured credentials were absent from checked browser bundles. The old saved session is expired; no password/session/account settings were changed.
- Ran the application status service once across all **12** synced receipts linked to the current Sandbox connection in the application Production database. All 12 verified **active**; no cancelled/deleted receipts and no failed checks. Amounts therefore remain unchanged. The new last-checked state and audit history are persisted. Report money totals and synced subtotals were independently compared with database sums for every represented date.
- Initial refresh performed zero accounting document writes. Only the explicitly marked Sandbox test receipt described above was cancelled/restored/deleted during acceptance.
- Private release evidence: `.local/flow-status-release-smoke-result.json` and `.local/flow-status-initial-sync.json`.
