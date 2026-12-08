import assert from "node:assert/strict";
import test from "node:test";
import { isHardenedRealtimeAuthorizationEnabled } from "./realtimeAuthorizationMode.js";

test("candidate-compatible Firebase issuance defaults off and fails closed on malformed flags", () => {
  assert.equal(isHardenedRealtimeAuthorizationEnabled({ NODE_ENV: "production" }), false);
  assert.equal(isHardenedRealtimeAuthorizationEnabled({ NODE_ENV: "test", AUTHZ_RTDB_HARDENED_ISSUANCE: "true" }), true);
  for (const value of ["yes", "TRUE", "1", true]) {
    assert.equal(isHardenedRealtimeAuthorizationEnabled({
      NODE_ENV: "test",
      AUTHZ_RTDB_HARDENED_ISSUANCE: value,
    }), false);
  }
});

test("production hardened issuance requires the separately approved enforcement flag", () => {
  const base = { NODE_ENV: "production", AUTHZ_RTDB_HARDENED_ISSUANCE: "true" };
  assert.equal(isHardenedRealtimeAuthorizationEnabled(base), false);
  assert.equal(isHardenedRealtimeAuthorizationEnabled({
    ...base,
    AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED: "true",
  }), true);
  assert.equal(isHardenedRealtimeAuthorizationEnabled({
    ...base,
    AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED: "false",
  }), false);
});
