# Self-service password recovery

Source prepared from live Vercel deployment `dpl_AMj4MaxYPcpYLUyRrFTNkFSSHZL6` on 17 December 2026. The isolated release directory is `D:/work/ck-password-recovery-release-20261217`. The user selected Gmail SMTP instead of Resend. The main checkout has unrelated uncommitted changes and predates the current multi-tenant deployment.

Users select **ลืมรหัสผ่าน?** on `/login`, enter their username or registered email, receive a 30-minute link, and set a different password of at least 12 characters (maximum 256 UTF-8 bytes). A successful reset invalidates all old password sessions across companies, all outstanding recovery links, and the login-attempt lockout. It does not change roles, memberships or active status. Disabled users and users without an active tenant cannot recover access using a link.

Existing users can set their own recovery address at `/account` under **อีเมลสำหรับกู้คืนบัญชี**, by confirming the address and their current password. Saving it revokes recovery links and old sessions, requiring login again. Forced temporary passwords must be changed first. The address is user-entered, not claimed to have been verified; a reset requires possession of the link delivered to that address. Users without an address or access to that mailbox need operator-assisted identity verification. An existing forgotten password cannot securely be recovered using a newly supplied, unregistered email.

## Configuration before activation

1. The Gmail sender owner enables 2-Step Verification and creates a dedicated 16-character App Password named CK Recycle. See [Google's instructions](https://support.google.com/accounts/answer/185833). A sender domain is not needed for the selected Gmail setup.
2. The user enters `CK_RECOVERY_GMAIL_USER` and `CK_RECOVERY_GMAIL_APP_PASSWORD` into the local private template `.local/gmail-smtp.env`, then signals readiness. Do not print or copy credentials into chat. `scripts/gmail-release-config.ts --verify` validates SMTP authentication over verified TLS without sending email; `--configure` uploads only these two variables to Vercel Production as sensitive variables. `NEXTAUTH_SECRET` and the canonical HTTPS `NEXTAUTH_URL` already configured for CK remain required. The app does not load the private file at runtime; only the explicit release CLI does.
3. Additive migration `019_password_recovery.sql` has been applied to staging and production. Existing financial, account and membership records were unchanged, and real PostgreSQL concurrent redemption was verified on staging. Details are in `PASSWORD-RECOVERY-RELEASE.md` and `.local` verification records. No additional production migration is needed for changing the sender.
4. Before production deployment, resolve the active deployment again, merge changes if it differs from the recorded source, and follow `D:/CK Recycle/AGENTS.md`. The web feature has not yet been deployed.
5. Verify real delivery only to an owned mailbox authorized by the user. SMTP acceptance does not guarantee inbox placement. The UI deliberately returns the same message for unknown/unrecoverable accounts and delivery failures. Logs contain only the sanitized `password_recovery_delivery_failed` event, never SMTP replies or credentials.

## Security and operation

- CSPRNG tokens have 256 bits of entropy; only SHA-256 digests are stored. Token URLs use fragments, which browsers do not send in HTTP requests; the reset form immediately removes the fragment from browser history. Pages prohibit indexing and set a no-referrer policy. Never log request bodies or email content.
- Tokens bind the global identity, current email and password session version. Password-row locks serialize redemption of different links for one user. Password update, link consumption and login-limit clearing are transactional. Concurrent redemption uses PostgreSQL row locks; PGlite integration tests do not simulate independent PostgreSQL connections.
- Recovery does not require a current session, selected company or company header. Origin and JSON checks remain mandatory. Request bodies are limited to 4 KiB. Vercel's trusted `x-vercel-forwarded-for` header supplies the IP budget. Non-Vercel hosts intentionally share a conservative `local` budget; configure trusted proxy handling before operating elsewhere.
- Persistent HMAC-keyed limits: 10 requests/IP and 3 requests/identifier in 15 minutes; 20 redemption attempts/IP; 10 email-change attempts/identity. Identifier throttling is silent. IP throttling returns 429 with Retry-After. Successful requests use a nine-second response budget with an eight-second SMTP deadline to reduce normal delivery timing differences. Exceptional database/network stalls can exceed this budget.
- Gmail SMTP is fixed to `smtp.gmail.com:465` with immediate TLS, certificate and hostname verification, structured sender/recipient addresses and an explicit envelope. The authenticated Gmail account is always the sender. App Password spacing is normalized. SMTP debug logging, file access and URL access are disabled. The eight-second AbortSignal closes the connection; cleanup also runs in `finally`. There is no automatic retry of an ambiguous send. A stable Message-ID helps trace a request but is not an SMTP idempotency guarantee. Delivery failure retains the short-lived link because a timeout can occur after acceptance. New link requests do not invalidate previous links until a password reset succeeds.
- The current patched Nodemailer 10.6.7 is installed as the alias `ck-gmail-smtp`, using its bundled types and Next's serverExternalPackages. This avoids the existing NextAuth 4 optional peer restriction to Nodemailer 7 without upgrading authentication or installing an older SMTP library. Node 20+ is required, consistent with the application's Next version. Gmail account quotas and delivery restrictions still apply; a regular Gmail password is never used.
- Schedule ordinary database maintenance to delete expired `password_reset_tokens` and limits with `window_start < now()-interval '1 day'`. No scheduled service or paid resource is added by this change.
- Design follows the relevant [OWASP recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).

## Validation

Verified locally on 17 December 2026: all 129 unit/integration tests, TypeScript, production build and four browser workflows passed. Mobile and desktop checks cover the complete recovery flow plus SMTP settings, secret-free metadata, blank-password preservation and tenant-admin denial. Staging PostgreSQL verified concurrent password redemption and concurrent settings saves.

The system operator can manage global SMTP at `/account` → **ตั้งค่าอีเมลระบบ**. Only server-provisioned `CK_SYSTEM_MAIL_ADMIN_IDS` identities have this capability. Migration 020 and the existing server encryption key protect saved SMTP passwords using AES-256-GCM. The global sender supports Gmail on SSL/TLS 465 or mandatory STARTTLS 587. Its password never returns to the browser. Settings are applied immediately from the database; environment Gmail credentials remain only a legacy fallback. The user's replacement Gmail App Password was authenticated and saved encrypted. No real email was sent during automated deployment preparation.

A complete original Resend implementation patch is retained in `D:/work/ck-password-reset-20261217/.local/password-recovery.patch` as historical context. Gmail SMTP replaces its transport in the release directory; deploy the current source and package lock rather than replaying the historical transport. Private configuration, verification logs and release helper scripts must not be uploaded as application source.

Run from the isolated source directory:

```powershell
npx tsx --test tests/password-recovery.test.ts tests/passwords.test.ts tests/tenancy.test.ts
node --import tsx --test --test-concurrency=2 tests/*.test.ts
npm run typecheck
npm run build
npx playwright test --config playwright.recovery.config.ts
```

The browser suite uses an ephemeral mock database and an explicit local Node preload that captures only synthetic `@example.test` mail. The app has no test mail transport switch or publicly accessible mailbox endpoint. No real password is reset and no real email is sent by these tests.
