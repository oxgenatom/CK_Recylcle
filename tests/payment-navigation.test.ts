import { test } from "node:test";
import assert from "node:assert/strict";
import { safeReturnPath } from "../lib/safe-return-path";

test("payment login return path retains intent and rejects external redirect forms", () => {
  assert.equal(
    safeReturnPath("/payments/123?action=confirm"),
    "/payments/123?action=confirm",
  );
  for (const target of [
    null,
    "",
    "https://attacker.example",
    "//attacker.example",
    "/\\attacker.example",
    "javascript:alert(1)",
    "/\n/attacker.example",
  ]) {
    assert.equal(safeReturnPath(target), "/");
  }
});
