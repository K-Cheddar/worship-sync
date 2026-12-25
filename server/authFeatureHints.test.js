process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createDigestFirestore } from "./fixtures/digestFirestore.js";

const auth = await import("../authService.js");
const { authHandlers, COLLECTIONS, getDoc, setDoc, seedActiveHumanBearerForServerTests } = auth;
afterEach(() => auth.setServerFirestoreForTests(null));

const createSession = () => ({
  destroy(callback) { callback?.(); },
  regenerate(callback) { delete this.auth; callback?.(); },
});

const createRes = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
  set() { return this; },
});

const call = async (handler, { session, headers, body = {} }) => {
  const response = createRes();
  await handler({ session, headers, body, params: {}, query: {} }, response);
  return response;
};

const createAccountContext = async (churchId, userId) => {
  const session = createSession();
  const { humanApiToken } = await seedActiveHumanBearerForServerTests({
    req: { session }, userId, email: `${userId}@example.test`, churchId,
  });
  const headers = { authorization: `Bearer ${humanApiToken}` };
  const bootstrap = await call(authHandlers.getAuthMe, { session, headers });
  assert.equal(bootstrap.statusCode, 200);
  headers["x-csrf-token"] = bootstrap.payload.csrfToken;
  return { session, headers };
};

const createCookieContext = async (churchId, userId) => {
  const session = { auth: { sessionKind: "human", userId, churchId } };
  const headers = {};
  const bootstrap = await call(authHandlers.getAuthMe, { session, headers });
  assert.equal(bootstrap.statusCode, 200);
  assert.equal(bootstrap.payload.authenticated, true);
  headers["x-csrf-token"] = bootstrap.payload.csrfToken;
  return { session, headers };
};

test("feature hint acknowledgement follows the human account across churches", async () => {
  const userId = `feature_hint_user_${Date.now()}`;
  const first = await createAccountContext("feature_hint_church_a", userId);
  const saved = await call(authHandlers.acknowledgeOwnFeatureHint, {
    ...first,
    body: { featureId: "home-customization-v1" },
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.payload.acknowledgedFeatureHints, ["home-customization-v1"]);

  const repeated = await call(authHandlers.acknowledgeOwnFeatureHint, {
    ...first,
    body: { featureId: "home-customization-v1" },
  });
  assert.deepEqual(repeated.payload.acknowledgedFeatureHints, ["home-customization-v1"]);
  const persistedAcknowledgements = (await getDoc(COLLECTIONS.users, userId)).acknowledgedFeatureHints;

  // The test seeder replaces the user row when creating a second church; keep
  // the account-level field as production's merge-based profile writes do.
  const second = await createAccountContext("feature_hint_church_b", userId);
  await setDoc(COLLECTIONS.users, userId, {
    acknowledgedFeatureHints: persistedAcknowledgements,
  }, { merge: true });
  const nextChurchBootstrap = await call(authHandlers.getAuthMe, second);
  assert.equal(nextChurchBootstrap.statusCode, 200);
  assert.deepEqual(nextChurchBootstrap.payload.user.acknowledgedFeatureHints, ["home-customization-v1"]);
});

test("feature hint acknowledgement rejects invalid identifiers", async () => {
  const context = await createAccountContext("feature_hint_invalid_church", `feature_hint_invalid_${Date.now()}`);
  const response = await call(authHandlers.acknowledgeOwnFeatureHint, {
    ...context,
    body: { featureId: "home customization" },
  });
  assert.equal(response.statusCode, 400);
});

test("concurrent acknowledgements retain both account-level feature IDs in Firestore", async () => {
  const userId = "feature_hint_transaction_user";
  const churchIds = ["feature_hint_transaction_church_a", "feature_hint_transaction_church_b"];
  const memberships = Object.fromEntries(churchIds.map((churchId) => [`${churchId}_${userId}`, {
    churchId, userId, role: "member", controllerAccess: "full", status: "active",
  }]));
  const churches = Object.fromEntries(churchIds.map((churchId) => [churchId, {
    churchId, name: churchId, status: "active", contentDatabaseKey: `rtdb_${churchId}`,
  }]));
  const database = createDigestFirestore({
    users: { [userId]: { uid: userId, email: "feature-hints@example.test", displayName: "Feature Hints" } },
    churches,
    memberships,
  });
  auth.setServerFirestoreForTests(database);
  const [first, second] = await Promise.all(churchIds.map((churchId) => createCookieContext(churchId, userId)));

  const results = await Promise.all([
    call(authHandlers.acknowledgeOwnFeatureHint, { ...first, body: { featureId: "home-customization-v1" } }),
    call(authHandlers.acknowledgeOwnFeatureHint, { ...second, body: { featureId: "another-feature-v1" } }),
  ]);
  expectServerSuccess(results);

  const storedUser = await getDoc(COLLECTIONS.users, userId);
  assert.deepEqual(storedUser.acknowledgedFeatureHints.sort(), [
    "another-feature-v1", "home-customization-v1",
  ]);
  const otherChurchBootstrap = await call(authHandlers.getAuthMe, second);
  assert.deepEqual(otherChurchBootstrap.payload.user.acknowledgedFeatureHints.sort(), [
    "another-feature-v1", "home-customization-v1",
  ]);
});

const expectServerSuccess = (results) => {
  for (const result of results) assert.equal(result.statusCode, 200);
};
