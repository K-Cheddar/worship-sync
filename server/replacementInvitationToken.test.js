import test from "node:test";
import assert from "node:assert/strict";
import {
  createReplacementInvitationResponseUrl,
  createReplacementInvitationToken,
  readReplacementInvitationToken,
} from "./replacementInvitationToken.js";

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

test("production never falls back to the development invitation signing secret", async () => {
  const prior = {
    nodeEnv: process.env.NODE_ENV,
    invitationSecret: process.env.AUTH_REPLACEMENT_INVITATION_TOKEN_SECRET,
    sessionSecret: process.env.AUTH_SESSION_SECRET,
  };
  try {
    process.env.NODE_ENV = "production";
    process.env.AUTH_REPLACEMENT_INVITATION_TOKEN_SECRET = "dev-auth-secret";
    delete process.env.AUTH_SESSION_SECRET;
    const production = await import(`./replacementInvitationToken.js?production-secret-${Date.now()}`);
    assert.equal(production.replacementInvitationTokenSecret, "");
    const token = createReplacementInvitationToken("dev-auth-secret", payload, expiresAt);
    assert.deepEqual(production.readReplacementInvitationToken("", token, 0), {
      valid: false,
      reason: "unconfigured",
    });
    assert.throws(() => production.createReplacementInvitationResponseUrl({ payload, expiresAtMs: expiresAt }), TypeError);
  } finally {
    if (prior.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prior.nodeEnv;
    if (prior.invitationSecret === undefined) delete process.env.AUTH_REPLACEMENT_INVITATION_TOKEN_SECRET;
    else process.env.AUTH_REPLACEMENT_INVITATION_TOKEN_SECRET = prior.invitationSecret;
    if (prior.sessionSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
    else process.env.AUTH_SESSION_SECRET = prior.sessionSecret;
  }
});

