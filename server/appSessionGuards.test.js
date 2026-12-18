import assert from "node:assert/strict";
import test from "node:test";

import { createAppSessionGuards } from "./appSessionGuards.js";

const createRes = () => {
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  return res;
};

const runMiddleware = async (middleware, req) => {
  const res = createRes();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled, req };
};

test("requireAppSession allows authenticated non-display sessions with a database", async () => {
  const { requireAppSession } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      database: "rtdb_church_1",
      appAccess: "full",
      churchId: "church_1",
      user: { uid: "user_1", displayName: "Ada" },
    }),
  });

  const { res, nextCalled, req } = await runMiddleware(requireAppSession, {});
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(req.appSession.userId, "user_1");
  assert.equal(req.appSession.actorId, "user_1");
  assert.equal(req.appSession.username, "Ada");
  assert.equal(req.appSession.sessionKind, "human");
  assert.equal(req.appSession.access, "full");
  assert.equal(req.appSession.churchId, "church_1");
});

test("requireAppSession derives workstation chat identity from the device", async () => {
  const { requireAppSession } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "workstation",
      database: "rtdb_church_1",
      appAccess: "music",
      churchId: "church_1",
      role: "member",
      device: {
        deviceId: "workstation_1",
        operatorName: "Jordan",
        label: "Sanctuary",
      },
    }),
  });

  const { nextCalled, req } = await runMiddleware(requireAppSession, {});
  assert.equal(nextCalled, true);
  assert.equal(req.appSession.actorId, "workstation_1");
  assert.equal(req.appSession.username, "Jordan");
  assert.equal(req.appSession.sessionKind, "workstation");
});

test("requireMutationCsrf verifies mutating app requests", async () => {
  let checkedRequest = null;
  const guards = createAppSessionGuards({
    resolveRequestBootstrap: async () => null,
    assertRequestCsrf: async (req) => {
      checkedRequest = req;
    },
  });
  const req = { headers: { "x-csrf-token": "token" } };
  const allowed = await runMiddleware(guards.requireMutationCsrf, req);
  assert.equal(allowed.nextCalled, true);
  assert.equal(checkedRequest, req);

  const deniedGuards = createAppSessionGuards({
    resolveRequestBootstrap: async () => null,
    assertRequestCsrf: async () => {
      const error = Object.assign(
        new Error("Could not verify this request."),
        { code: "AUTH_CSRF_MISMATCH" },
      );
      error.statusCode = 403;
      throw error;
    },
  });
  const denied = await runMiddleware(deniedGuards.requireMutationCsrf, req);
  assert.equal(denied.res.statusCode, 403);
  assert.deepEqual(denied.res.payload, {
    error: "Could not verify this request.",
    code: "AUTH_CSRF_MISMATCH",
  });
});

test("requireAppSession rejects unauthenticated and display sessions", async () => {
  const unauth = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({ authenticated: false }),
  });
  const display = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "display",
      database: "rtdb_church_1",
    }),
  });
  const noDb = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      database: "",
    }),
  });
  const boom = createAppSessionGuards({
    resolveRequestBootstrap: async () => {
      throw new Error("bootstrap failed");
    },
  });

  for (const guards of [unauth, display, noDb]) {
    const { res, nextCalled } = await runMiddleware(
      guards.requireAppSession,
      {},
    );
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.match(String(res.payload?.error || ""), /sign in/i);
  }

  const unavailable = await runMiddleware(boom.requireAppSession, {});
  assert.equal(unavailable.nextCalled, false);
  assert.equal(unavailable.res.statusCode, 503);
  assert.equal(unavailable.res.payload.code, "AUTHORIZATION_UNAVAILABLE");
});

test("authorization lookup failures stay indeterminate in REST and CSRF guards", async () => {
  for (const error of [
    Object.assign(new Error("Firestore is unavailable"), { code: "unavailable" }),
    Object.assign(new Error("deadline exceeded"), { code: "deadline-exceeded" }),
    Object.assign(new TypeError("network interruption"), { code: "ECONNRESET" }),
  ]) {
    const guards = createAppSessionGuards({
      resolveRequestBootstrap: async () => { throw error; },
      assertRequestCsrf: async () => { throw error; },
    });
    const rest = await runMiddleware(guards.requireAppSession, {});
    assert.equal(rest.res.statusCode, 503);
    assert.equal(rest.res.payload.code, "AUTHORIZATION_UNAVAILABLE");

    const csrf = await runMiddleware(guards.requireMutationCsrf, {});
    assert.equal(csrf.res.statusCode, 503);
    assert.equal(csrf.res.payload.code, "AUTHORIZATION_UNAVAILABLE");
  }
});

test("requireFullAppAccess allows full and blocks view", async () => {
  const { requireFullAppAccess } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({}),
  });

  const allowed = await runMiddleware(requireFullAppAccess, {
    appSession: { access: "full" },
  });
  assert.equal(allowed.nextCalled, true);

  const blocked = await runMiddleware(requireFullAppAccess, {
    appSession: { access: "view" },
  });
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.res.statusCode, 403);
  assert.match(String(blocked.res.payload?.error || ""), /full access/i);
});

test("board moderation is independent while destructive administration stays inherited", async () => {
  const cases = [
    ["admin", { sessionKind: "human", role: "admin", controllerAccess: "view" }, true, true],
    ["full controller", { sessionKind: "human", role: "member", controllerAccess: "full" }, true, true],
    ["standalone moderator", { sessionKind: "human", role: "member", controllerAccess: "none", permissions: { boards: { moderate: true } } }, true, false],
    ["music only", { sessionKind: "human", role: "member", controllerAccess: "music", permissions: { boards: { moderate: false } } }, false, false],
    ["full workstation", { sessionKind: "workstation", appAccess: "full" }, true, true],
    ["view workstation", { sessionKind: "workstation", appAccess: "view" }, false, false],
  ];
  for (const [name, principal, mayModerate, mayAdminister] of cases) {
    const guards = createAppSessionGuards({
      resolveRequestBootstrap: async () => ({
        authenticated: true,
        churchId: "church_1",
        database: "db_church_1",
        ...principal,
      }),
    });
    const { requireAppSession, requireBoardModeration, requireBoardAdministration } = guards;
    const request = {};
    const session = await runMiddleware(requireAppSession, request);
    assert.equal(session.nextCalled, true, `${name} must authenticate`);
    const moderation = await runMiddleware(requireBoardModeration, request);
    const administration = await runMiddleware(requireBoardAdministration, request);
    assert.equal(moderation.nextCalled, mayModerate, `${name} moderation`);
    assert.equal(administration.nextCalled, mayAdminister, `${name} administration`);
  }
});

test("requireChurchAdmin allows human admins and blocks members or device sessions", async () => {
  const { requireChurchAdmin } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({}),
  });

  const allowed = await runMiddleware(requireChurchAdmin, {
    appSession: { sessionKind: "human", role: "admin" },
  });
  assert.equal(allowed.nextCalled, true);

  const blocked = await runMiddleware(requireChurchAdmin, {
    appSession: { sessionKind: "human", role: "member" },
  });
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.res.statusCode, 403);
  assert.match(String(blocked.res.payload?.error || ""), /church admin/i);

  const deviceBlocked = await runMiddleware(requireChurchAdmin, {
    appSession: { sessionKind: "workstation", role: "admin" },
  });
  assert.equal(deviceBlocked.nextCalled, false);
  assert.equal(deviceBlocked.res.statusCode, 403);
});

test("requireSongAudioEditAccess allows full and music, blocks view", async () => {
  const { requireSongAudioEditAccess } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({}),
  });

  for (const access of ["full", "music"]) {
    const result = await runMiddleware(requireSongAudioEditAccess, {
      appSession: { access },
    });
    assert.equal(result.nextCalled, true);
  }

  const blocked = await runMiddleware(requireSongAudioEditAccess, {
    appSession: { access: "view" },
  });
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.res.statusCode, 403);
  assert.match(String(blocked.res.payload?.error || ""), /music access/i);
});

test("assertSongAudioChurchAccess enforces church match", () => {
  const { assertSongAudioChurchAccess } = createAppSessionGuards({
    resolveRequestBootstrap: async () => ({}),
  });

  const okRes = createRes();
  assert.equal(
    assertSongAudioChurchAccess(
      {
        appSession: { churchId: "church_1" },
        params: { churchId: "church_1" },
      },
      okRes,
    ),
    true,
  );
  assert.equal(okRes.statusCode, 200);

  const badRes = createRes();
  assert.equal(
    assertSongAudioChurchAccess(
      { appSession: { churchId: "church_1" }, params: { churchId: "other" } },
      badRes,
    ),
    false,
  );
  assert.equal(badRes.statusCode, 403);
  assert.match(String(badRes.payload?.error || ""), /church is not available/i);
});

test("church resource browsing allows human read-only sessions but excludes workstations", async () => {
  const {
    requireChurchResourceBrowseAccess,
    requireChurchResourceReferenceReadAccess,
    requireChurchResourceViewAccess,
    requireChurchResourceEditAccess,
  } =
    createAppSessionGuards({ resolveRequestBootstrap: async () => ({}) });

  const humanView = await runMiddleware(requireChurchResourceViewAccess, {
    appSession: { sessionKind: "human", access: "view" },
  });
  assert.equal(humanView.nextCalled, true);

  const humanSpecificRead = await runMiddleware(requireChurchResourceReferenceReadAccess, {
    appSession: { sessionKind: "human", access: "view" },
  });
  assert.equal(humanSpecificRead.nextCalled, true);

  const workstation = await runMiddleware(requireChurchResourceViewAccess, {
    appSession: { sessionKind: "workstation", access: "full" },
  });
  assert.equal(workstation.nextCalled, false);
  assert.equal(workstation.res.statusCode, 403);

  const workstationSpecificRead = await runMiddleware(requireChurchResourceReferenceReadAccess, {
    appSession: { sessionKind: "workstation", access: "full" },
  });
  assert.equal(workstationSpecificRead.nextCalled, false);
  assert.equal(workstationSpecificRead.res.statusCode, 403);

  const authorizedWorkstationRead = await runMiddleware(requireChurchResourceReferenceReadAccess, {
    appSession: { sessionKind: "workstation", access: "full" },
    authorizedChurchResourceReference: true,
  });
  assert.equal(authorizedWorkstationRead.nextCalled, true);

  const browseAlias = await runMiddleware(requireChurchResourceBrowseAccess, {
    appSession: { sessionKind: "human", access: "view" },
  });
  assert.equal(browseAlias.nextCalled, true);
  assert.equal(requireChurchResourceViewAccess, requireChurchResourceBrowseAccess);

  const music = await runMiddleware(requireChurchResourceViewAccess, {
    appSession: { sessionKind: "human", access: "music" },
  });
  assert.equal(music.nextCalled, true);

  for (const access of ["view", "music"]) {
    const readOnlyEdit = await runMiddleware(requireChurchResourceEditAccess, {
      appSession: { sessionKind: "human", access },
    });
    assert.equal(readOnlyEdit.nextCalled, false);
    assert.equal(readOnlyEdit.res.statusCode, 403);
  }
});
