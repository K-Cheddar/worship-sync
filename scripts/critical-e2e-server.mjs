import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const safeLoopback = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);

const makeCouchFixture = () => {
  const databases = new Map();
  const database = (name) => {
    if (!databases.has(name)) databases.set(name, { docs: new Map(), seq: 0, waiters: new Set() });
    return databases.get(name);
  };
  const wake = (db) => {
    for (const waiter of [...db.waiters]) waiter();
  };
  const sendError = (res, status, error, reason) => res.status(status).json({ error, reason });

  return async (req, res) => {
    if (!safeLoopback(req)) return sendError(res, 403, "forbidden", "Loopback fixture only");
    const requestUrl = new URL(req.originalUrl, "http://127.0.0.1");
    const parts = requestUrl.pathname.slice("/__e2e/couch".length).split("/").filter(Boolean);
    const name = decodeURIComponent(parts.shift() || "");
    if (!name || !/^[a-z0-9_$()+/-]{1,180}$/i.test(name)) return sendError(res, 400, "bad_request", "Invalid fixture database name");
    const db = database(name);
    const endpoint = parts.join("/");

    if (endpoint === "" && req.method === "GET") {
      return res.json({ db_name: name, doc_count: db.docs.size, update_seq: db.seq, instance_start_time: "critical-e2e" });
    }
    if (endpoint === "" && req.method === "PUT") return res.status(201).json({ ok: true });
    if (endpoint === "_ensure_full_commit" && req.method === "POST") return res.json({ ok: true, instance_start_time: "critical-e2e" });
    if (endpoint === "_security" && ["GET", "PUT"].includes(req.method)) return req.method === "GET" ? res.json({}) : res.json({ ok: true });

    if (endpoint === "_changes" && req.method === "GET") {
      const sinceText = requestUrl.searchParams.get("since") || "0";
      const since = sinceText === "now" ? db.seq : Number(sinceText) || 0;
      const changes = () => [...db.docs.values()]
        .filter((entry) => entry.seq > since)
        .sort((left, right) => left.seq - right.seq)
        .map((entry) => ({
          seq: entry.seq,
          id: entry.doc._id,
          changes: entry.doc._deleted ? [] : [{ rev: entry.doc._rev }],
          ...(entry.doc._deleted ? { deleted: true } : {}),
          ...(requestUrl.searchParams.get("include_docs") === "true" ? { doc: entry.doc } : {}),
        }));
      let rows = changes();
      if (rows.length === 0 && requestUrl.searchParams.get("feed") === "longpoll") {
        await new Promise((resolveWait) => {
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timeout);
            db.waiters.delete(check);
            req.off("aborted", finish);
            res.off("close", finish);
            resolveWait();
          };
          const check = () => { if (db.seq > since) finish(); };
          const timeoutMs = Math.min(30_000, Math.max(100, Number(requestUrl.searchParams.get("timeout")) || 25_000));
          const timeout = setTimeout(finish, timeoutMs);
          db.waiters.add(check);
          req.once("aborted", finish);
          res.once("close", finish);
          check();
        });
        if (res.destroyed) return;
        rows = changes();
      }
      return res.json({ results: rows, last_seq: db.seq, pending: 0 });
    }

    if (endpoint === "_revs_diff" && req.method === "POST") {
      const missing = {};
      for (const [id, revisions] of Object.entries(req.body || {})) {
        const stored = db.docs.get(id)?.doc;
        const known = new Set(stored?._rev ? [stored._rev] : []);
        const absent = (Array.isArray(revisions) ? revisions : []).filter((rev) => !known.has(rev));
        if (absent.length) missing[id] = { missing: absent };
      }
      return res.json(missing);
    }

    if (endpoint === "_bulk_docs" && req.method === "POST") {
      const results = [];
      for (const input of Array.isArray(req.body?.docs) ? req.body.docs : []) {
        if (!input?._id) continue;
        const doc = { ...input, _rev: input._rev || `1-${sha256(`${input._id}:${db.seq + 1}`).slice(0, 12)}` };
        db.seq += 1;
        db.docs.set(doc._id, { doc, seq: db.seq });
        results.push({ ok: true, id: doc._id, rev: doc._rev });
      }
      wake(db);
      return res.json(results);
    }

    if (endpoint === "_bulk_get" && req.method === "POST") {
      const results = (Array.isArray(req.body?.docs) ? req.body.docs : []).map(({ id, rev }) => {
        const stored = db.docs.get(id)?.doc;
        return {
          id,
          docs: stored && (!rev || stored._rev === rev) ? [{ ok: stored }] : [{ error: { id, rev, error: "not_found", reason: "missing" } }],
        };
      });
      return res.json({ results });
    }

    if (endpoint === "_all_docs" && req.method === "GET") {
      const rows = [...db.docs.values()].filter(({ doc }) => !doc._deleted).map(({ doc }) => ({ id: doc._id, key: doc._id, value: { rev: doc._rev } }));
      return res.json({ total_rows: rows.length, offset: 0, rows });
    }

    if (endpoint.startsWith("_local/") && req.method === "GET") {
      const stored = db.docs.get(endpoint);
      return stored ? res.json(stored.doc) : sendError(res, 404, "not_found", "missing");
    }
    if (endpoint.startsWith("_local/") && ["PUT", "DELETE"].includes(req.method)) {
      const doc = req.method === "DELETE" ? { _id: endpoint, _deleted: true } : { ...(req.body || {}), _id: endpoint };
      doc._rev = `${Number((db.docs.get(endpoint)?.doc?._rev || "0-0").split("-")[0]) + 1}-${sha256(`${endpoint}:${db.seq + 1}`).slice(0, 12)}`;
      db.seq += 1;
      db.docs.set(endpoint, { doc, seq: db.seq });
      return res.json({ ok: true, id: endpoint, rev: doc._rev });
    }

    if (endpoint && req.method === "GET") {
      const stored = db.docs.get(endpoint)?.doc;
      return stored ? res.json(stored) : sendError(res, 404, "not_found", "missing");
    }
    return sendError(res, 501, "not_implemented", `Unsupported Couch fixture operation: ${req.method} ${endpoint}`);
  };
};

export async function startCriticalE2EServer({ repoRoot, clientRoot, port, envDir, fixtureSecret, churchId, userId, email, displayToken }) {
  const requireClient = createRequire(resolve(clientRoot, "package.json"));
  const express = createRequire(resolve(repoRoot, "package.json"))("express");
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  const { createServer: createViteServer } = await import(pathToFileURL(requireClient.resolve("vite")).href);
  const { authHandlers, authRuntimeInfo, COLLECTIONS, seedActiveHumanBearerForServerTests, setDoc, setFirebaseAuthForServerTests, setVerifyIdTokenForServerTests } = await import(pathToFileURL(resolve(repoRoot, "authService.js")).href);
  if (authRuntimeInfo.hasFirebaseAdmin || authRuntimeInfo.hasFirestore || authRuntimeInfo.hasRealtimeDatabase) {
    throw new Error("Critical E2E server refused Firebase Admin, Firestore, or server RTDB configuration.");
  }

  const testAuth = {
    async createCustomToken(uid, claims) {
      const issuedAt = Math.floor(Date.now() / 1000);
      return `${encode({ alg: "none", typ: "JWT" })}.${encode({
        iss: "critical-e2e@demo-worshipsync.iam.gserviceaccount.com",
        sub: "critical-e2e@demo-worshipsync.iam.gserviceaccount.com",
        aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
        iat: issuedAt,
        exp: issuedAt + 3600,
        uid,
        claims: { ...claims, worshipsyncE2E: true },
      })}.`;
    },
    async getUser(uid) {
      if (uid !== userId) throw new Error("Unknown synthetic emulator user.");
      return { uid, email, displayName: "Critical E2E Operator", emailVerified: true, providerData: [{ providerId: "password" }] };
    },
  };
  setFirebaseAuthForServerTests(testAuth);
  setVerifyIdTokenForServerTests(async (token) => {
    const payloadPart = String(token).split(".")[1];
    if (!payloadPart) throw new Error("Invalid Auth Emulator token.");
    const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    const expectedAudience = process.env.FIREBASE_PROJECT_ID;
    if (claims.aud !== expectedAudience || claims.iss !== `https://securetoken.google.com/${expectedAudience}` ||
        claims.sub !== userId || claims.email !== email || claims.exp <= Math.floor(Date.now() / 1000)) {
      throw new Error("Auth Emulator identity did not match the isolated test fixture.");
    }
    return { uid: userId, email, email_verified: true, name: "Critical E2E Operator", firebase: claims.firebase };
  });

  const seedReq = { headers: {}, body: {}, session: {} };
  const seeded = await seedActiveHumanBearerForServerTests({
    req: seedReq,
    userId,
    email,
    churchId,
    churchName: "Synthetic critical E2E church",
    role: "admin",
    appAccess: "full",
  });
  if (seeded.churchId !== churchId) throw new Error("Server fixture seeded an unexpected church.");
  await setDoc(COLLECTIONS.displayDevices, "critical-e2e-projector", {
    churchId,
    deviceId: "critical-e2e-projector",
    label: "Critical E2E projector",
    surfaceType: "projector",
    outputId: null,
    credentialHash: sha256(displayToken),
    revokedAt: null,
  });

  const sessions = new Map();
  app.use((req, res, next) => {
    let sessionId = String(req.headers.cookie || "").split(";").map((value) => value.trim()).find((value) => value.startsWith("critical_e2e_session="))?.slice("critical_e2e_session=".length);
    if (!sessionId) sessionId = sha256(`${Date.now()}:${Math.random()}`).slice(0, 32);
    if (!sessions.has(sessionId)) sessions.set(sessionId, {});
    req.session = sessions.get(sessionId);
    req.session.destroy = (callback) => { sessions.delete(sessionId); callback?.(); };
    res.append("Set-Cookie", `critical_e2e_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax`);
    next();
  });

  app.get("/api/auth/me", authHandlers.getAuthMe);
  app.post("/api/auth/session", authHandlers.createHumanSession);
  app.get("/api/auth/shared-data-token", authHandlers.createSharedDataToken);
  app.get("/api/getDbSession", (_req, res) => res.json({ success: true, message: "Synthetic local Couch fixture session" }));
  app.post("/__e2e/trust-device", async (req, res) => {
    if (!safeLoopback(req)) return res.status(403).json({ error: "Loopback only" });
    const provided = Buffer.from(String(req.headers["x-critical-e2e-secret"] || ""));
    const expected = Buffer.from(fixtureSecret);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return res.status(403).json({ error: "Fixture authorization required" });
    const { deviceId, userAgent, platform } = req.body || {};
    if (!/^critical-e2e-[a-z0-9-]{12,80}$/i.test(deviceId || "") || typeof userAgent !== "string" || userAgent.length > 512 || typeof platform !== "string" || platform.length > 100) {
      return res.status(400).json({ error: "Invalid synthetic browser identity" });
    }
    const deviceFingerprintHash = sha256(JSON.stringify({ deviceId, userAgent, platform }));
    await setDoc(COLLECTIONS.trustedHumanDevices, deviceId, {
      userId,
      deviceFingerprintHash,
      label: "Critical E2E browser",
      platformType: platform,
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      revokedAt: null,
    });
    return res.status(204).end();
  });
  app.use("/__e2e/couch", makeCouchFixture());
  app.use("/api", (_req, res) => res.status(404).json({ errorMessage: "This API is unavailable in the isolated E2E server." }));

  // vite.config.ts defines its root relative to cwd; dotenv was already pinned
  // to the temporary empty file before this switch.
  process.chdir(clientRoot);
  const httpServer = createServer(app);
  let vite;
  try {
    vite = await createViteServer({
      root: clientRoot,
      configFile: resolve(clientRoot, "vite.config.ts"),
      envDir,
      mode: "critical-e2e",
      server: { middlewareMode: true, hmr: { server: httpServer, host: "127.0.0.1" } },
    });
    app.use(vite.middlewares);
    app.use((error, _req, res, _next) => {
      if (!res.headersSent) res.status(500).type("text/plain").send(`Isolated E2E server error: ${error?.name || "Error"}`);
    });
    await new Promise((resolveListen, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(port, "127.0.0.1", resolveListen);
    });
  } catch (error) {
    try { await vite?.close(); } catch { /* preserve original server startup failure */ }
    if (httpServer.listening) await new Promise((resolveClose) => httpServer.close(() => resolveClose()));
    throw error;
  }

  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      await vite.close();
      await new Promise((resolveClose, reject) => httpServer.close((error) => error ? reject(error) : resolveClose()));
      sessions.clear();
    },
  };
}
