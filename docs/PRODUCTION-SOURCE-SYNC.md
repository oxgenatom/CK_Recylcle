# Production source baseline — 22 December 2026

The main checkout and GitHub default branch `feat/receiving-app` were reconciled with https://ck-recycle.vercel.app, deployment `dpl_CRHQzAKhE91FPYMEXXA2q1Cze5M6` (301 source files). This records already deployed work; it does not publish another deployment.

Application code, routes, styles, migrations, dependencies and production configuration match deployment bytes. Source hashes and explicit repository exceptions are recorded in [production-source-manifest.json](production-source-manifest.json). Local release reports and AGENTS.md production-release rules are retained. Git ignore rules and this baseline record are repository housekeeping files.

The missing production changes were receipt PNG export/native sharing and configurable reference prefixes, followed by Thai Buddhist receipt dates and the updated total label deployed while the first synchronization's CI was running. Their components, dependency lockfile, service changes, tests and documentation were imported. Existing home navigation, company scoping, payment corrections and bill-only FlowAccount remarks sync remain included.

Six validated CI/fixture repairs remain newer than deployment copies: `.github/workflows/ci.yml`, `playwright.config.ts`, `playwright.flowaccount.config.ts`, `playwright.recovery.config.ts`, `scripts/mock-server.ts` and `tests/e2e/receiving.spec.ts`. They select correct fixtures, use Chromium by default in CI and keep interrupted-submission fixtures valid. Their deployment copies were checked against the prior baseline to confirm no intervening engineering change was lost. Replacing them would restore known CI failures.

The downloaded FlowAccount OpenAPI reference (`docs/flowaccount.openapi.yml`) remains ignored under the existing repository policy. Its local copy matches production and is recorded in the manifest; application code does not depend on this reference file at runtime.

The baseline includes returned-payment bank corrections, bill-only FlowAccount remarks sync, payment-to-source receipt links and the printable receipt viewer, receipt settings, company-scoped FlowAccount configuration, password recovery, tenancy and LINE commands. The receipt-settings migration is `022_receipt_print_settings.sql`; migration 017 belongs to tenancy.

## Preserved local work

Before replacing files in each reconciliation, tracked and non-ignored source files were backed up with hashes, binary patches and a Git bundle at `D:/work/ck-github-production-sync-20261222` and `D:/work/ck-github-production-sync-20261222-r2`. No files needed archiving in these rounds. Ignored credentials, Vercel linkage and local data remain in place. Previous cleanup evidence is at `D:/work/ck-main-production-sync-20261222`.

During that earlier cleanup, six files absent from production were archived and removed from the active checkout:

- `Dockerfile.line-worker`: historical local worker packaging, absent from the deployed web source.
- `lib/flowaccount/catalog-comparison.ts` and its test: the production implementation compares snapshots directly in receipts.ts.
- `migrations/017_receipt_print_settings.sql`: obsolete migration numbering; the deployed equivalent is 022.
- `tests/e2e/admin-background.spec.ts` and `tests/purchase-discount.test.ts`: local-only test files, preserved for future review rather than treated as deployed source.

The current branch and its existing history were retained. Repository-local `core.autocrlf=false` preserves the original deployed file bytes, which contain both LF and CRLF. `.gitignore` continues excluding real environment files, credentials, build caches and local artifacts while allowing `.env.example`.

## Verification and remaining work

Validation results are recorded in the source manifest and the backup folder's logs. No database migrations were run against production, no accounting documents or payments were written, no LINE messages were sent, and no deployment was created by this reconciliation.

The real FlowAccount Sandbox write test remains incomplete: authentication succeeded, but data APIs returned HTTP 504 before any test bill could be created. Having this code in Git or production does not establish successful real-API write interoperability. See [SANDBOX-BANK-NOTE-VERIFICATION.md](SANDBOX-BANK-NOTE-VERIFICATION.md).

For future production releases, follow AGENTS.md: resolve the active deployment again and rebase if another chat has changed it. This baseline is historical evidence, not permission to deploy a stale snapshot. Web-source synchronization also does not replace the separately deployed Railway worker packages.
