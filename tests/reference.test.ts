import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptReference } from '../lib/reference';
test('daily bill reference keeps the production two-digit minimum and preserves larger numbers', () => {
  assert.equal(receiptReference('2026-10-20', 1), 'CK-20261020-01');
  assert.equal(receiptReference('2026-10-20', 23), 'CK-20261020-23');
  assert.equal(receiptReference('2026-10-21', 1), 'CK-20261021-01');
  assert.equal(receiptReference('2026-10-20', 100), 'CK-20261020-100');
  assert.equal(receiptReference('2026-10-20', 99999), 'CK-20261020-99999');
  for (const n of [0, -1, 1.5, 100000]) assert.throws(() => receiptReference('2026-10-20', n));
});
