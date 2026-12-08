import express from "express";
import session from "express-session";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { createTeamsStreamRouteHandler } from "./teamsStreamRoute.js";
import {
  addTeamsSseClient,
  configureTeamsSseTransport,
  emitTeamsEvent,
  removeTeamsSseClient,
} from "./teamsSse.js";

if (process.env.WORSHIPSYNC_AUTH_LIFECYCLE_HARNESS !== "1") {
  throw new Error("The human credential process harness is test-only.");
}
if (process.env.GCLOUD_PROJECT !== "demo-worshipsync") {
  throw new Error("The human credential process harness requires demo-worshipsync.");
}
process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";

const auth = await import("../authService.js");
const firebaseApp = initializeApp(
  {
    projectId: "demo-worshipsync",
    databaseURL: `https://${process.env.RTDB_NAMESPACE || "demo-worshipsync-default-rtdb"}.firebaseio.com`,
  },
  `human-credential-harness-${process.pid}`,
);
const firestore = getFirestore(firebaseApp);
const realtimeDatabase = getDatabase(firebaseApp);
let transactionCalls = 0;
let revokeBeforeNextTransaction = null;
let transactionBarrier = null;
const firestoreForAuth = new Proxy(firestore, {
  get(target, property) {
    if (property === "runTransaction") {
      return async (callback, options) => {
        transactionCalls += 1;
        if (transactionBarrier) {
          const barrier = transactionBarrier;
          barrier.arrived += 1;
          if (barrier.arrived >= barrier.expected) {
            transactionBarrier = null;
            barrier.release();
          }
          await barrier.promise;
        }
        if (revokeBeforeNextTransaction) {
          const credentialId = revokeBeforeNextTransaction;
          revokeBeforeNextTransaction = null;
          await target.collection(auth.COLLECTIONS.humanApiCredentials)
            .doc(credentialId)
            .update({ revokedAt: new Date().toISOString() });
        }
        return target.runTransaction(callback, options);
      };
    }
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
auth.setServerFirestoreForTests(firestoreForAuth);
auth.setServerRealtimeDatabaseForTests(realtimeDatabase);
configureTeamsSseTransport({ getFirestore: () => firestoreForAuth });

const app = express();
app.use(express.json());
app.use(session({
  secret: `human-credential-harness-${process.pid}`,
  resave: false,
  saveUninitialized: false,
}));
app.use("/api", auth.createHumanCredentialHttpLifecycle());
app.get("/api/auth/me", auth.authHandlers.getAuthMe);
app.post("/api/auth/logout", auth.authHandlers.logout);
app.get("/api/churches/:churchId/teams/stream", createTeamsStreamRouteHandler({
  requireBroadTeamsViewSession: auth.requireBroadTeamsViewSession,
  addTeamsSseClient,
  removeTeamsSseClient,
  heartbeatIntervalMs: 30,
  maxConnectionLifetimeMs: 10_000,
}));
app.get("/api/test/authenticated", async (req, res) => {
  try {
    const bootstrap = await auth.resolveRequestBootstrap(req);
    return res.json({ authenticated: bootstrap?.authenticated === true });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message });
  }
});
app.post("/api/test/csrf-mutation", async (req, res) => {
  try {
    await auth.assertServerCsrf(req);
    return res.json({ success: true });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      code: error.code || "AUTHORIZATION_UNAVAILABLE",
      error: error.message || "Could not verify current access.",
    });
  }
});

// This loopback-only route exists solely to mint a real Firestore-backed test
// credential after the test has seeded its synthetic user and membership.
app.post("/__test/sign-in", async (req, res) => {
  const userId = String(req.body?.userId || "");
  const churchId = String(req.body?.churchId || "");
  if (!userId || !churchId) return res.status(400).json({ error: "Identity required." });
  try {
    const payload = await auth.appendHumanApiToken(
      {
        headers: { origin: "null", "x-worshipsync-client": "electron" },
        session: req.session,
      },
      { cookie() { return this; } },
      { authenticated: true },
      { user: { uid: userId }, church: { churchId }, device: null },
    );
    if (!payload.humanApiToken) return res.status(500).json({ error: "Credential issue failed." });
    return res.json({ humanApiToken: payload.humanApiToken });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || "Credential issue failed." });
  }
});

app.post("/__test/legacy-session", (req, res) => {
  const userId = String(req.body?.userId || "");
  const churchId = String(req.body?.churchId || "");
  if (!userId || !churchId) return res.status(400).json({ error: "Identity required." });
  req.session.auth = { sessionKind: "human", userId, churchId, issuedAt: Date.now() };
  return res.json({ success: true });
});

app.post("/__test/rotate", async (req, res) => {
  const parentToken = String(req.body?.parentToken || "");
  const userId = String(req.body?.userId || "");
  const churchId = String(req.body?.churchId || "");
  if (!parentToken || !userId || !churchId) {
    return res.status(400).json({ error: "Credential and identity required." });
  }
  try {
    const payload = await auth.appendHumanApiToken(
      {
        headers: {
          authorization: `Bearer ${parentToken}`,
          origin: "null",
          "x-worshipsync-client": "electron",
        },
        session: req.session,
      },
      { cookie() { return this; } },
      { authenticated: true },
      { user: { uid: userId }, church: { churchId }, device: null },
    );
    return res.json({ humanApiToken: payload.humanApiToken || null });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || "Credential rotation failed." });
  }
});

app.post("/__test/operation-counts/reset", (_req, res) => {
  transactionCalls = 0;
  return res.json({ success: true });
});

app.post("/__test/emit-teams-event", (req, res) => {
  const churchId = String(req.body?.churchId || "");
  if (!churchId) return res.status(400).json({ error: "Church id required." });
  emitTeamsEvent(churchId, "schedule-updated");
  return res.json({ success: true });
});

app.get("/__test/operation-counts", (_req, res) =>
  res.json({ transactionCalls }),
);

app.post("/__test/renewal-concurrency-barrier", (_req, res) => {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  transactionBarrier = { expected: 2, arrived: 0, promise, release };
  return res.json({ success: true });
});

app.post("/__test/revoke-before-next-transaction", (req, res) => {
  const credentialId = String(req.body?.credentialId || "");
  if (!credentialId) return res.status(400).json({ error: "Credential id required." });
  revokeBeforeNextTransaction = credentialId;
  return res.json({ success: true });
});

const server = app.listen(0, "127.0.0.1", () => {
  process.stdout.write(`WORSHIPSYNC_HUMAN_AUTH_READY=${JSON.stringify({ port: server.address().port })}\n`);
});

const shutdown = async () => {
  server.close();
  auth.setServerFirestoreForTests(null);
  auth.setServerRealtimeDatabaseForTests(null);
  await deleteApp(firebaseApp).catch(() => {});
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
