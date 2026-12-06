import express from "express";
import session from "express-session";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

if (process.env.WORSHIPSYNC_AUTH_LIFECYCLE_HARNESS !== "1") {
  throw new Error("The human credential process harness is test-only.");
}
if (process.env.GCLOUD_PROJECT !== "demo-worshipsync") {
  throw new Error("The human credential process harness requires demo-worshipsync.");
}
process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";

const auth = await import("../authService.js");
const firebaseApp = initializeApp(
  { projectId: "demo-worshipsync" },
  `human-credential-harness-${process.pid}`,
);
auth.setServerFirestoreForTests(getFirestore(firebaseApp));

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

const server = app.listen(0, "127.0.0.1", () => {
  process.stdout.write(`WORSHIPSYNC_HUMAN_AUTH_READY=${JSON.stringify({ port: server.address().port })}\n`);
});

const shutdown = async () => {
  server.close();
  auth.setServerFirestoreForTests(null);
  await deleteApp(firebaseApp).catch(() => {});
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
