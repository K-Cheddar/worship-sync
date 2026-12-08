import assert from "node:assert/strict";
import test from "node:test";
import { createBoardMutationOriginGuard } from "./boardMutationOrigin.js";

const run = async (guard, { headers = {}, session, appSession } = {}) => {
  let continued = false;
  const result = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  await guard({ headers, session, appSession }, result, () => { continued = true; });
  return { continued, ...result };
};

test("cookie sessions require an approved Origin even with a Bearer header", async () => {
  let csrfChecks = 0;
  const guard = createBoardMutationOriginGuard({
    allowedOrigins: ["https://worshipsync.example"],
    assertRequestCsrf: async () => { csrfChecks += 1; },
  });
  const cookieSession = { sessionKind: "human" };
  const appSession = { sessionKind: "human" };

  const missing = await run(guard, {
    headers: { authorization: "Bearer attacker-controlled-header" },
    session: { auth: cookieSession },
    appSession,
  });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.continued, false);
  assert.equal(csrfChecks, 0);

  const approved = await run(guard, {
    headers: { origin: "https://worshipsync.example", authorization: "Bearer token" },
    session: { auth: cookieSession },
    appSession,
  });
  assert.equal(approved.continued, true);
});

test("non-cookie bearer requests require token CSRF when no app session is mounted", async () => {
  let csrfChecks = 0;
  const guard = createBoardMutationOriginGuard({
    allowedOrigins: ["https://worshipsync.example"],
    assertRequestCsrf: async () => { csrfChecks += 1; },
  });
  const result = await run(guard, {
    headers: { authorization: "Bearer valid-explicit-token" },
  });
  assert.equal(result.continued, true);
  assert.equal(csrfChecks, 1);
});

test("validated workstation tokens remain usable but cookie workstations require Origin", async () => {
  const guard = createBoardMutationOriginGuard({
    allowedOrigins: ["https://worshipsync.example"],
  });
  const tokenRequest = await run(guard, {
    appSession: { sessionKind: "workstation", workstationTokenProvided: true },
  });
  assert.equal(tokenRequest.continued, true);

  const cookieRequest = await run(guard, {
    session: { auth: { sessionKind: "workstation" } },
    appSession: { sessionKind: "workstation", workstationTokenProvided: false },
  });
  assert.equal(cookieRequest.statusCode, 403);
  assert.equal(cookieRequest.continued, false);
});

test("missing, null, and unapproved Origins are denied for cookie/public requests", async () => {
  const guard = createBoardMutationOriginGuard({
    allowedOrigins: ["https://worshipsync.example"],
  });
  for (const origin of [undefined, "null", "https://attacker.example"]) {
    const headers = origin === undefined ? {} : { origin };
    const result = await run(guard, {
      headers,
      session: { auth: { sessionKind: "human" } },
      appSession: { sessionKind: "human" },
    });
    assert.equal(result.statusCode, 403);
    assert.equal(result.continued, false);
  }
});
