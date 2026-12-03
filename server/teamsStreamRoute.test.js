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
  churchId = "church-a",
  heartbeatIntervalMs = 60_000,
  maxConnectionLifetimeMs = 60_000,
} = {}) => {
  const app = express();
  let authorizationChecks = 0;
  let added = 0;
  let removed = 0;
  let initialRequest;
  app.use((req, _res, next) => {
    initialRequest = req;
    req.appSession = { churchId };
    next();
  });
  const requireBroadTeamsViewSession = async (req, churchId) => {
    authorizationChecks += 1;
    assert.notEqual(req, initialRequest);
    if (!allowed.value) throw new Error("Teams access required");
    assert.equal(churchId, req.appSession.churchId);
    return {
      authenticated: true,
      sessionKind: "human",
      churchId,
    };
  };
  app.get(
    "/api/churches/:churchId/teams/stream",
    createTeamsStreamRouteHandler({
      requireBroadTeamsViewSession,
      addTeamsSseClient: (...args) => { added += 1; return addTeamsSseClient(...args); },
      removeTeamsSseClient: (...args) => { removed += 1; return removeTeamsSseClient(...args); },
      heartbeatIntervalMs,
      maxConnectionLifetimeMs,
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
    get authorizationChecks() { return authorizationChecks; },
    get added() { return added; },
    get removed() { return removed; },
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
};

const readUntil = async (reader, expected) => {
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes(expected)) {
    let timeout;
    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timed out reading SSE")), 1500);
      }),
    ]).finally(() => clearTimeout(timeout));
    const { value, done } = result;
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
};

test("Teams stream rechecks fresh access on invalidation and sends no data payload", async (t) => {
  const churchId = "route-live-check";
  const running = await startStreamServer({ churchId });
  t.after(() => running.close());
  const response = await fetch(running.url);
  assert.equal(response.status, 200);
  assert.equal(running.authorizationChecks, 1, `before event checks=${running.authorizationChecks}`);
  const reader = response.body.getReader();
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
  const { done } = await reader.read();
  assert.equal(done, true);
  assert.equal(bounded.added, 1);
  assert.equal(bounded.removed, 1);
});

