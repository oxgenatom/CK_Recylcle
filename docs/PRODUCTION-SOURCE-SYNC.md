# Production source baseline — 22 December 2026

The main checkout was reconciled with the exact active source of https://ck-recycle.vercel.app, deployment `dpl_DUGjL2uhfBav1DxS4nMebzKeVEoh`. This records already deployed work; it does not publish another deployment.

All application code, routes, styles, migrations, dependencies, build configuration and deployed tests were copied from that deployment and verified by file hash. Source hashes and explicit documentation exceptions are recorded in [production-source-manifest.json](production-source-manifest.json). Local release reports and the existing AGENTS.md production-release rules are retained. Git ignore rules and this baseline record are repository housekeeping files.

The downloaded FlowAccount OpenAPI reference (`docs/flowaccount.openapi.yml`) remains ignored under the existing repository policy. Its local copy matches production and is recorded in the manifest; application code does not depend on this reference file at runtime.

The baseline includes returned-payment bank corrections, bill-only FlowAccount remarks sync, payment-to-source receipt links and the printable receipt viewer, receipt settings, company-scoped FlowAccount configuration, password recovery, tenancy and LINE commands. The receipt-settings migration is `022_receipt_print_settings.sql`; migration 017 belongs to tenancy.

## Preserved local work

Before replacing any file, all tracked and non-ignored untracked source files were backed up with hashes. Existing Git history was saved in a verified bundle, alongside staged and unstaged binary patches and the original status. Backup location: `D:/work/ck-main-production-sync-20261222` (`before/`, `plan.json`, `repository-before.bundle`, `staged.patch`, `unstaged.patch`). Ignored local credentials, Vercel linkage and local data were left in place.

Six files absent from production were archived in that backup and removed from the active checkout:

- `Dockerfile.line-worker`: historical local worker packaging, absent from the deployed web source.
- `lib/flowaccount/catalog-comparison.ts` and its test: the production implementation compares snapshots directly in receipts.ts.
- `migrations/017_receipt_print_settings.sql`: obsolete migration numbering; the deployed equivalent is 022.
- `tests/e2e/admin-background.spec.ts` and `tests/purchase-discount.test.ts`: local-only test files, preserved for future review rather than treated as deployed source.

The current branch and its existing history were retained. Repository-local `core.autocrlf=false` preserves the original deployed file bytes, which contain both LF and CRLF. `.gitignore` continues excluding real environment files, credentials, build caches and local artifacts while allowing `.env.example`.

## Verification and remaining work

Validation results are recorded in the source manifest and the backup folder's logs. No database migrations were run against production, no accounting documents or payments were written, no LINE messages were sent, and no deployment was created by this reconciliation.

The real FlowAccount Sandbox write test remains incomplete: authentication succeeded, but data APIs returned HTTP 504 before any test bill could be created. Having this code in Git or production does not establish successful real-API write interoperability. See [SANDBOX-BANK-NOTE-VERIFICATION.md](SANDBOX-BANK-NOTE-VERIFICATION.md).

For future production releases, follow AGENTS.md: resolve the active deployment again and rebase if another chat has changed it. This baseline is historical evidence, not permission to deploy a stale snapshot. Web-source synchronization also does not replace the separately deployed Railway worker packages.
