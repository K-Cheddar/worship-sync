import test from "node:test";
import assert from "node:assert/strict";
import { createReplacementInvitationToken, readReplacementInvitationToken } from "./replacementInvitationToken.js";

const secret = "test-replacement-invitation-secret";
const payload = { invitationId: "intent-1", churchId: "church-1", memberId: "member-1" };
const expiresAt = Date.parse("2026-12-03T12:00:00.000Z");

test("replacement token is signed, scoped, and expires", () => {
  const token = createReplacementInvitationToken(secret, payload, expiresAt);
  assert.match(token, /^ri\.replacement-invitation-v1\./);
  assert.deepEqual(readReplacementInvitationToken(secret, token, expiresAt - 1), { valid: true, payload, expiresAt });
  assert.equal(readReplacementInvitationToken(secret, token, expiresAt).reason, "expired");
  assert.equal(readReplacementInvitationToken("different-secret", token).reason, "signature");
});

test("replacement token tampering and other-purpose credentials are rejected", () => {
  const token = createReplacementInvitationToken(secret, payload, expiresAt);
  const parts = token.split(".");
  parts[3] = Buffer.from("another-intent").toString("base64url");
  assert.equal(readReplacementInvitationToken(secret, parts.join(".")).reason, "signature");
  assert.equal(readReplacementInvitationToken(secret, `assignment.${token}`).reason, "malformed");
  assert.throws(() => createReplacementInvitationToken(secret, { churchId: "church" }, expiresAt), TypeError);
});

