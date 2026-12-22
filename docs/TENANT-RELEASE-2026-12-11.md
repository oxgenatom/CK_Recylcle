# CK Tenant production release — prepared, awaiting backup authorization

วันที่ 11 ธันวาคม 2026 (Asia/Bangkok)

## Source

- Current production baseline: `dpl_FeuD8JSFLXk7ua6vWJ87GM6WPExN`
- Downloaded 198 source files and verified their SHA-1 identifiers against Vercel.
- Release branch: `codex/ck-tenancy-production`.
- Merged the Tenant change with the current receipt bank comparison and daily payment summary changes.
- Preserved production `app/globals.css` and `lib/reference.ts` byte for byte, including draft-delete position and two-digit minimum receipt numbering.
- Verified 166 untouched source files still match the production baseline.

## Validation

- Unit/service regression: 91 passed, 0 failed. The production source has one fewer catalog comparison test than the original development checkout.
- Browser on production build: 4 passed across mobile and tablet, including signup, second company, separate tab scopes, invitations, viewer restrictions and suspension.
- Production build, TypeScript and diff whitespace check passed.
- Applied pending additive migrations through 017 on the existing isolated Railway staging database after verifying its identity and TLS.
- Existing staging receipt/account/company membership invariants remained unchanged during the migration transaction.
- Real PostgreSQL checks passed: concurrent company quota, last active owner, locking the membership view, company isolation and suspension.
- Staging validation fixtures use random passwords. No FlowAccount document or LINE message was sent by these checks.
- Prepared separate LINE and submission worker packages from the release source; neither has been deployed.

## Production preflight

- Confirmed production database identity/TLS and ledger through 016 using read-only queries.
- Existing company `ck-recycle-production` has one active admin, eligible to become the initial Tenant owner.
- Production currently has 599 receiving documents. No document, account or membership was changed by this preparation.
- Web and both workers do not yet have the Tenant flags or integration encryption key.
- A new integration encryption key must be configured on web and both workers without changing the existing LINE encryption key or FlowAccount approval settings.
- No demo Tenant, demo account or demo receipt will be copied into production.

## Pending backup authorization

Automatic approval review rejected downloading a full production backup to the local computer because it would export production data without direct authorization. No local production backup was created.

Railway's managed volume backup API is unavailable on this workspace's current plan (Pro required). No plan upgrade was requested or performed.

The alternative is a PostgreSQL custom-format backup kept within the existing Railway database volume, with restricted file permissions and a validated archive listing/checksum. Registering a temporary SSH key for this operation was also rejected by automatic approval review because it adds a production access credential without direct authorization. A question requesting this specific authorization has been presented to the user. No key was created or registered.

Production migration, environment changes, web deployment/promotion and worker deployment remain pending. After authorization: create and verify the server backup, recheck the active production deployment, apply only migration 017 transactionally, configure Tenant variables/key, deploy the prepared workers and web, verify source hashes and live behavior, then remove the temporary SSH key. Abort and rebase if the production baseline changed.
