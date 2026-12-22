// Loaded explicitly by the local E2E runner only; never imported by the application.
if (process.env.CK_RECOVERY_E2E !== 'true' || process.env.VERCEL || process.env.NODE_ENV === 'production' && !process.env.CK_TEST_PRODUCTION_SERVER) {
  throw new Error('recovery_mail_hook_requires_local_e2e');
}
const { registerHooks } = require('node:module');
// Resolve both native ESM imports and CommonJS requires to this local synthetic transport.
// No runtime app flag or publicly accessible mailbox endpoint is introduced.
const source = `
import { appendFileSync } from 'node:fs';
export function createTransport(options) {
  if (options.host !== 'smtp.gmail.com' || !((options.port === 465 && options.secure) || (options.port === 587 && options.requireTLS))) throw new Error('invalid_gmail_test_transport');
  return { async verify() { return true; }, async sendMail(message) {
    const recipients = message.envelope.to;
    if (!recipients.every(address => address.endsWith('@example.test'))) throw new Error('synthetic_recipients_only');
    appendFileSync(process.env.CK_TEST_MAILBOX, JSON.stringify({ to: recipients, text: message.text }) + '\\n');
    return { accepted: recipients, rejected: [] };
  }, close() {} };
}
export default { createTransport };
`;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'ck-gmail-smtp') return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  return nextResolve(specifier, context);
} });
