import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const safeLoopback = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);

const makeCouchProxy = ({ url, username, password }) => async (req, res) => {
  if (!safeLoopback(req)) return res.status(403).json({ error: "forbidden", reason: "Loopback fixture only" });
  const prefix = "/__e2e/couch";
  const suffix = req.originalUrl.slice(prefix.length) || "/";
  const headers = new Headers({
    accept: req.get("accept") || "application/json",
    authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
  });
  const contentType = req.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const methodHasBody = !["GET", "HEAD"].includes(req.method);
  const body = methodHasBody && req.body !== undefined ? JSON.stringify(req.body) : undefined;
  if (body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  const abortController = new AbortController();
  req.once("aborted", () => abortController.abort());
  res.once("close", () => { if (!res.writableEnded) abortController.abort(); });

  try {
    const upstream = await fetch(`${url}${suffix}`, {
      method: req.method,
      headers,
      body,
      signal: abortController.signal,
    });
    res.status(upstream.status);
    for (const header of ["content-type", "content-length", "etag", "cache-control", "last-modified", "x-couch-request-id"]) {
      const value = upstream.headers.get(header);
      if (value) res.setHeader(header, value);
    }
    if (!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (error) {
    if (abortController.signal.aborted || res.destroyed) return;
    console.warn(`[critical-e2e-couch] Local CouchDB proxy failed (${error?.name || "request error"}).`);
    if (!res.headersSent) res.status(502).json({ error: "bad_gateway", reason: "Disposable CouchDB is unavailable" });
    else res.destroy();
  }
};

export async function startCriticalE2EServer({ repoRoot, clientRoot, port, envDir, fixtureSecret, churchId, userId, email, displayTokens, couchDb }) {
  if (!couchDb?.url || !couchDb?.username || !couchDb?.password) {
    throw new Error("Critical E2E requires the disposable local CouchDB connection.");
  }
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
  const displayDevices = [
    { id: "projector", surfaceType: "projector", outputId: "projector" },
    { id: "monitor", surfaceType: "monitor", outputId: "monitor" },
    { id: "lateProjector", surfaceType: "projector", outputId: "projector", deviceId: "critical-e2e-late-projector" },
  ];
  for (const display of displayDevices) {
    const deviceId = display.deviceId || `critical-e2e-${display.id.toLowerCase()}`;
    const token = displayTokens?.[display.id];
    if (typeof token !== "string" || !token) throw new Error(`Synthetic ${display.id} credential is missing.`);
    await setDoc(COLLECTIONS.displayDevices, deviceId, {
      churchId,
      deviceId,
      label: `Critical E2E ${display.id}`,
      surfaceType: display.surfaceType,
      outputId: display.outputId,
      credentialHash: sha256(token),
      status: "active",
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      revokedAt: null,
    });
  }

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
  app.use("/__e2e/couch", makeCouchProxy(couchDb));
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
