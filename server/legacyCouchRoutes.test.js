import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerLegacyCouchRoutes } from "./legacyCouchRoutes.js";

const startApp = async () => {
  const app = express();
  const calls = { session: 0, handler: 0 };
  const requireAppSession = (req, res, next) => {
    calls.session += 1;
    if (req.get("x-app-session") !== "valid") {
      return res.status(401).json({ error: "Sign in required." });
    }
    req.appSession = { userId: "user-1" };
    return next();
  };
  registerLegacyCouchRoutes(app, {
    requireAppSession,
    establishSharedCouchSession: (_req, res) => {
      calls.handler += 1;
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true });
    },
  });
  const server = app.listen(0);
  return {
    calls,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

test("the legacy /db proxy is retired for every method and path", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const response = await fetch(`${app.baseUrl}/db/worship-sync-any/_all_docs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ include_docs: true }),
  });
  assert.equal(response.status, 410);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match((await response.json()).error, /retired/i);
});

test("shared CouchDB session issuance requires an application session", async (t) => {
  const app = await startApp();
  t.after(app.close);
  const anonymous = await fetch(`${app.baseUrl}/api/getDbSession`);
  assert.equal(anonymous.status, 401);
  assert.equal(app.calls.handler, 0);

  const authenticated = await fetch(`${app.baseUrl}/api/getDbSession`, {
    headers: { "x-app-session": "valid" },
  });
  assert.equal(authenticated.status, 200);
  assert.equal(authenticated.headers.get("cache-control"), "no-store");
  assert.equal(app.calls.handler, 1);
});
