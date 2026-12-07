import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const enabled = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
if (process.env.AUTHZ_EMULATORS_REQUIRED === "true" && !enabled) {
  throw new Error("The authorization integration test requires the Firebase Auth emulator.");
}

const encodeSegment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const createUnsignedTestCustomToken = (uid, claims) => {
  const issuedAt = Math.floor(Date.now() / 1000);
  const projectId = process.env.GCLOUD_PROJECT || "demo-worshipsync-authz";
  const header = encodeSegment({ alg: "none", typ: "JWT" });
  const payload = encodeSegment({
    iss: "authz-emulator-test@example.com",
    sub: "authz-emulator-test@example.com",
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: issuedAt,
    exp: issuedAt + 3600,
    uid,
    claims,
  });
  return `${header}.${payload}.`;
};

const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

const exchangeCustomToken = async (customToken) => {
  const response = await fetch(
    `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const body = await response.json();
  assert.equal(response.ok, true, `Firebase Auth emulator exchange failed: ${JSON.stringify(body)}`);
  return body;
};

test("Firebase Auth exchange preserves credential-scoped realtime claims and refreshes identity", {
  skip: !enabled,
}, async () => {
  const projectId = process.env.GCLOUD_PROJECT || "demo-worshipsync-authz";
  const userId = "firebase-human-principal";
  const credentialIds = ["credential-one", "credential-two"];
  const claims = (applicationCredentialId) => ({
    worshipsyncRealtime: true,
    sessionKind: "human",
    churchId: "church-authz-test",
    principalUserId: userId,
    membershipId: "church-authz-test_firebase-human-principal",
    permissionsRevision: 4,
    applicationCredentialId,
    applicationCredentialRevision: 3,
    deviceId: "trusted-device-authz-test",
    trustedDeviceId: "trusted-device-authz-test",
    trustedDeviceRevision: 2,
    instanceId: `instance-${applicationCredentialId}`,
  });
  const identities = [];
  for (const applicationCredentialId of credentialIds) {
    const uid = `human_${createHash("sha256").update(`${userId}:${applicationCredentialId}`).digest("hex").slice(0, 40)}`;
    const response = await exchangeCustomToken(createUnsignedTestCustomToken(uid, claims(applicationCredentialId)));
    const idToken = decodePayload(response.idToken);
    assert.equal(idToken.aud, projectId);
    assert.equal(idToken.iss, `https://securetoken.google.com/${projectId}`);
    identities.push({ uid: response.localId, claims: idToken });
    assert.equal(response.localId, uid);
    assert.equal(idToken.sub, uid);
    assert.equal(idToken.principalUserId, userId);
    assert.equal(idToken.applicationCredentialId, applicationCredentialId);
    assert.equal(idToken.applicationCredentialRevision, 3);
    assert.equal(idToken.trustedDeviceId, "trusted-device-authz-test");
    assert.equal(idToken.trustedDeviceRevision, 2);
    assert.equal(idToken.instanceId, `instance-${applicationCredentialId}`);
  }
  assert.notEqual(identities[0].uid, identities[1].uid);
});
