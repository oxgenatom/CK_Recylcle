# No-VAT Sandbox acceptance — 21 October 2026

Owner authorized one no-VAT Sandbox test followed by deployment of the receiving workflow fixes.

- Ran `scripts/sandbox-no-vat-uat.ts --approved-test-data` through the application's real `save` and `submit` services, with the current Sandbox credentials and a verified staging database/TLS connection. Reused existing supplier/product masters. Applied the missing additive staging migration `008_daily_reference.sql`.
- Created Sandbox receipt **RI2026100012**, Flow ID **156105**. Quantity 1.2345 × price 8.50; line/net/grand total **10.49**, VAT **0.00**, discount zero. No Production accounting API call.
- Read the exact document back from Sandbox and verified external document ID, supplier, receipt/due dates, reference, notes, buyer “ทิพสุคนธ์ สิงคะกุล”, item ID/unit/quantity/price/amount, totals and awaiting-approval status. `isVatInclusive=false`; returned VAT zero. The no-VAT payload uses `isVat=false`.
- A second application submission was rejected with HTTP 409 before an external POST. Exactly one durable submission attempt remained. No approval, payment, deletion or master creation was performed.
- Durable execution journal and sanitized readback evidence: ignored `.local/sandbox-no-vat-uat-journal.json`. A stopped or ambiguous POST must never be repeated automatically.
- Local unit/service suite: 45 passed. Previous mobile/tablet workflow checks: 20 cases passed after correcting obsolete test selectors. Optimized Production build and TypeScript checks passed.
- Read-only deployment database preflight verified the separate Production database identity/TLS and existing migration 008; zero active submissions. Hosting Production currently uses the FlowAccount **Sandbox** environment; this release preserves that setting and does not enable real accounting writes.

Official no-VAT SimpleDocument contract: https://developers.flowaccount.com/announcements/Apr-19-2024/ (`isVatInclusive=false`, `isVat=false`, `vatAmount=0`).

## Deployment and post-release checks

- Production deployment `dpl_DYhdViqv81uSq7FqFDpa74q1puHs` (`ck-recycle-c26j49jh2-oxygenatoms-projects.vercel.app`) reached Ready and was promoted to https://ck-recycle.vercel.app on 21 October 2026, approximately 23:08 Asia/Bangkok.
- Before promotion, the protected deployment returned HTTP 200 for the homepage and 401 for unauthenticated receipts access. After promotion, browser checks on the canonical domain confirmed the new supplier suggestions, no-VAT default, successful-send reset, buyer name, and report-print code were present.
- All four checked private APIs (`me`, `receipts`, `masters`, daily report) returned 401 without login. Checked browser bundles contained none of the configured credentials. Existing saved browser session was expired (401), so authenticated hosted actions were not claimed as tested and no account/password/session settings were changed.
- The deployment used the existing Vercel Production environment unchanged. No real Production accounting document was created. The previously active deployment `dpl_5dWBFGm8erVwK5PRdp7PWzA9gtfV` remains available as a rollback target; the additive database migration must be retained.
- Private post-release evidence: `.local/feedback-release-smoke-result.json`.
