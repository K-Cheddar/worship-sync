import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import {
  addTeamsSseClient,
  emitTeamsEvent,
  removeTeamsSseClient,
} from "./teamsSse.js";
import { createTeamsStreamRouteHandler } from "./teamsStreamRoute.js";

const startStreamServer = async ({
  allowed = { value: true },
  authorizationFailure = { value: null },
  grantAccess = { value: false },
  churchId = "church-a",
  heartbeatIntervalMs = 60_000,
  maxConnectionLifetimeMs = 60_000,
  shadowEvaluate,
} = {}) => {
  const app = express();
  let authorizationChecks = 0;
  let added = 0;
  let removed = 0;
  let scopedAuthorizationChecks = 0;
  let initialRequest;
  app.use((req, _res, next) => {
    initialRequest = req;
    req.appSession = { churchId };
    next();
  });
  const requireBroadTeamsViewSession = async (req, churchId) => {
    authorizationChecks += 1;
    assert.notEqual(req, initialRequest);
    if (authorizationFailure.value) throw authorizationFailure.value;
    if (!allowed.value) return null;
    assert.equal(churchId, req.appSession.churchId);
    return {
      authenticated: true,
      sessionKind: "human",
      churchId,
      permissions: { teams: "edit" },
    };
  };
  app.get(
    "/api/churches/:churchId/teams/stream",
    createTeamsStreamRouteHandler({
      requireBroadTeamsViewSession,
      resolveGrantAwareScheduleStreamPrincipal: async (_req, requestedChurchId) => {
        scopedAuthorizationChecks += 1;
        if (!grantAccess.value) return null;
        return {
          authenticated: true,
          sessionKind: "human",
          churchId: requestedChurchId,
          grantAwareScheduleReader: true,
        };
      },
      addTeamsSseClient: (...args) => { added += 1; return addTeamsSseClient(...args); },
      removeTeamsSseClient: (...args) => { removed += 1; return removeTeamsSseClient(...args); },
      heartbeatIntervalMs,
      maxConnectionLifetimeMs,
      shadowEvaluate,
      onError: () => {},
    }),
  );
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}/api/churches/${churchId}/teams/stream`,
    server,
    allowed,
    authorizationFailure,
    get authorizationChecks() { return authorizationChecks; },
    get scopedAuthorizationChecks() { return scopedAuthorizationChecks; },
    get added() { return added; },
    get removed() { return removed; },
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
};

test("grant-scoped schedule readers get only generic stream invalidations and are rechecked after revocation", async (t) => {
  const grantAccess = { value: true };
  const churchId = "route-grant-schedule-reader";
  const running = await startStreamServer({ allowed: { value: false }, grantAccess, churchId });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  assert.equal(running.scopedAuthorizationChecks, 1);
  const reader = response.body.getReader();
  const verified = await readUntil(reader, "authorization-verified");
  assert.match(verified, /"type":"authorization-verified"/);
  emitTeamsEvent(churchId, "schedule-updated", {
    schedule: { scheduleId: "private-schedule", assignments: { private: "member" } },
  });
  const invalidation = await readUntil(reader, "teams-data-changed");
  assert.match(invalidation, /"scope":"teams"/);
  assert.doesNotMatch(invalidation, /private-schedule|assignments|member/);

  grantAccess.value = false;
  emitTeamsEvent(churchId, "schedule-updated");
  const revoked = await readUntil(reader, "access-revoked");
  assert.match(revoked, /"type":"access-revoked"/);
  assert.equal(running.scopedAuthorizationChecks, 3);
  assert.equal((await reader.read()).done, true);
});

test("Teams stream delivery does not wait for shadow comparison", async (t) => {
  const running = await startStreamServer({
    churchId: "route-shadow-does-not-block",
    shadowEvaluate: () => new Promise(() => {}),
  });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const event = await readUntil(reader, "authorization-verified");
  assert.match(event, /"type":"authorization-verified"/);
  await reader.cancel();
});

const readUntil = async (reader, expected) => {
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes(expected)) {
    let timeout;
    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out reading SSE: ${expected}`)), 1500);
      }),
    ]).finally(() => clearTimeout(timeout));
    const { value, done } = result;
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
};

const readToEnd = async (reader) => {
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
};

test("Teams stream rechecks fresh access on invalidation and sends no data payload", async (t) => {
  const churchId = "route-live-check";
  const running = await startStreamServer({ churchId });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-worshipsync-authorization-capability"), "teams");
  const serverNow = Number(response.headers.get("x-worshipsync-authorization-server-time"));
  const leaseExpiresAt = Number(response.headers.get("x-worshipsync-authorization-expires-at"));
  assert.equal(leaseExpiresAt - serverNow, 24 * 60 * 60 * 1000);
  assert.equal(running.authorizationChecks, 1, `before event checks=${running.authorizationChecks}`);
  const reader = response.body.getReader();
  const leaseEvent = await readUntil(reader, "authorization-verified");
  assert.match(leaseEvent, /"churchId":"route-live-check"/);
  emitTeamsEvent(churchId, "schedule-updated", {
    schedule: { assignments: { private: "member" } },
  });
  const event = await readUntil(reader, "teams-data-changed");
  assert.match(event, /"scope":"teams"/);
  assert.doesNotMatch(event, /assignments|member/);
  assert.equal(running.authorizationChecks, 2, `checks=${running.authorizationChecks}, added=${running.added}, removed=${running.removed}`);
  await reader.cancel();
  for (let attempt = 0; attempt < 20 && running.removed === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(running.added, 1);
  assert.equal(running.removed, 1);
});

test("Teams stream closes and emits access-revoked after heartbeat reauthorization", async (t) => {
  const access = { value: true };
  const running = await startStreamServer({
    allowed: access,
    churchId: "route-heartbeat-revoke",
    heartbeatIntervalMs: 40,
  });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  access.value = false;
  const event = await readUntil(reader, "access-revoked");
  assert.match(event, /"type":"access-revoked"/);
  assert.equal(running.authorizationChecks, 2, `checks=${running.authorizationChecks}, added=${running.added}, removed=${running.removed}`);
  const end = await reader.read();
  assert.equal(end.done, true);
});

test("Teams stream closes without access-revoked when Firestore authorization lookup times out", async (t) => {
  const failure = { value: null };
  const running = await startStreamServer({
    authorizationFailure: failure,
    churchId: "route-firestore-timeout",
    heartbeatIntervalMs: 60_000,
  });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  failure.value = Object.assign(new Error("temporary lookup failure"), { code: "deadline-exceeded" });
  emitTeamsEvent("route-firestore-timeout", "schedule-updated");
  const eventText = await readToEnd(reader);
  assert.doesNotMatch(eventText, /access-revoked/);
  assert.equal(running.authorizationChecks, 2);
  assert.equal(running.removed, 1);
});

test("Teams stream closes without access-revoked for a temporary authorization service failure", async (t) => {
  const failure = { value: null };
  const running = await startStreamServer({
    authorizationFailure: failure,
    churchId: "route-auth-service-unavailable",
    heartbeatIntervalMs: 60_000,
  });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  failure.value = Object.assign(new Error("temporary service failure"), { statusCode: 503 });
  emitTeamsEvent("route-auth-service-unavailable", "schedule-updated");
  const eventText = await readToEnd(reader);
  assert.doesNotMatch(eventText, /access-revoked/);
  assert.equal(running.authorizationChecks, 2);
  assert.equal(running.removed, 1);
});

test("revocation while disconnected is rejected on reconnect", async (t) => {
  const access = { value: true };
  const running = await startStreamServer({
    allowed: access,
    churchId: "route-disconnected-revoke",
    heartbeatIntervalMs: 60_000,
  });
  t.after(() => running.close());
  const firstResponse = await fetch(running.url);
  assert.equal(firstResponse.status, 200);
  await firstResponse.body.cancel();
  access.value = false;

  const reconnectResponse = await fetch(running.url);
  assert.equal(reconnectResponse.status, 403);
  assert.deepEqual(await reconnectResponse.json(), { error: "Teams access required" });
  assert.equal(running.added, 1);
  assert.equal(running.removed, 1);
});

test("unauthenticated admission remains a recoverable 401 response", async (t) => {
  const failure = { value: null };
  const running = await startStreamServer({
    authorizationFailure: failure,
    churchId: "route-auth-required",
  });
  t.after(() => running.close());
  failure.value = Object.assign(new Error("expired session"), { statusCode: 401 });
  const response = await fetch(running.url);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Authentication required" });
  assert.equal(running.added, 0);
});

test("Teams stream rejects a church mismatch before opening SSE", async (t) => {
  const running = await startStreamServer({ churchId: "route-church-mismatch" });
  t.after(() => running.close());
  const response = await fetch(running.url.replace("route-church-mismatch/teams", "other-church/teams"));
  assert.equal(response.status, 403);
  assert.equal(running.authorizationChecks, 0);
  assert.equal(running.added, 0);
});

test("Teams stream rejects unauthorized admission and enforces a bounded lifetime", async (t) => {
  const denied = await startStreamServer({
    allowed: { value: false },
    churchId: "route-denied-admission",
  });
  t.after(() => denied.close());
  const deniedResponse = await fetch(denied.url);
  assert.equal(deniedResponse.status, 403);
  assert.equal(denied.added, 0);

  const bounded = await startStreamServer({
    churchId: "route-bounded-lifetime",
    heartbeatIntervalMs: 60_000,
    maxConnectionLifetimeMs: 40,
  });
  t.after(() => bounded.close());
  const response = await fetch(bounded.url);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const eventText = await readToEnd(reader);
  assert.match(eventText, /authorization-verified/);
  assert.equal(bounded.added, 1);
  assert.equal(bounded.removed, 1);
});

