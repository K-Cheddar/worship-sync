import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { after, before } from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";

const projectId = process.env.GCLOUD_PROJECT || "demo-worship-sync";
const databaseNamespace = process.env.RTDB_NAMESPACE || `${projectId}-default-rtdb`;
const port = Number(process.env.RTDB_EMULATOR_PORT || 9100);
const baseUrl = `http://127.0.0.1:${port}/`;
const ruleset = process.env.RTDB_RULESET;
if (!new Set(["baseline", "candidate"]).has(ruleset)) {
  throw new Error("RTDB_RULESET must be baseline or candidate.");
}

const memberRows = Object.fromEntries([
  ["user-admin", { active: true, permissionsRevision: 7 }],
  ["user-full", { active: true, permissionsRevision: 7 }],
  ["user-view", { active: true, permissionsRevision: 7 }],
  ["user-music", { active: true, permissionsRevision: 7 }],
  ["user-none", { active: true, permissionsRevision: 7 }],
  ["user-board", { active: true, permissionsRevision: 7 }],
  ["user-services", { active: true, permissionsRevision: 7 }],
  ["user-teams", { active: true, permissionsRevision: 7 }],
  ["user-revoked", { active: false, permissionsRevision: 7 }],
  ["user-stale", { active: true, permissionsRevision: 7 }],
].map(([userId, value]) => [
  `church-a_${userId}`,
  { ...value, churchId: "church-a", userId, membershipId: `church-a_${userId}` },
]));

const deviceRows = {
  "ws-full": { active: true, revision: 2, churchId: "church-a", deviceId: "ws-full", authUid: "workstation_ws-full" },
  "ws-revoked": { active: false, revision: 2, churchId: "church-a", deviceId: "ws-revoked", authUid: "workstation_ws-revoked" },
  "ws-stale": { active: true, revision: 3, churchId: "church-a", deviceId: "ws-stale", authUid: "workstation_ws-stale" },
  "display-a": { active: true, revision: 4, churchId: "church-a", deviceId: "display-a", authUid: "display_display-a" },
  "display-b": { active: true, revision: 1, churchId: "church-a", deviceId: "display-b", authUid: "display_display-b" },
};

const applicationCredentialRows = {};
const trustedDeviceRows = {};

const adminApp = initializeApp({
  projectId,
  databaseURL: `https://${databaseNamespace}.firebaseio.com`,
}, `rtdb-rules-${ruleset}`);
const adminDatabase = getDatabase(adminApp);

const encodeSegment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tokenFor = (uid, claims = {}) => {
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = encodeSegment({ alg: "none", typ: "JWT" });
  const payload = encodeSegment({
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: uid,
    user_id: uid,
    iat: issuedAt,
    exp: issuedAt + 3600,
    auth_time: issuedAt,
    firebase: { sign_in_provider: "custom", identities: {} },
    ...claims,
  });
  return `${header}.${payload}.`;
};

const authClaims = {
  worshipsyncRealtime: true,
  churchId: "church-a",
  sessionKind: "human",
  permissionsRevision: 7,
};
const humanToken = (uid, claims = {}) => {
  const applicationCredentialId = claims.applicationCredentialId || `app-${uid}`;
  const applicationCredentialRevision = claims.applicationCredentialRevision ?? 1;
  const trustedDeviceId = claims.trustedDeviceId || claims.deviceId || `trusted-${uid}`;
  const trustedDeviceRevision = claims.trustedDeviceRevision ?? 1;
  trustedDeviceRows[trustedDeviceId] = {
    schemaVersion: 1,
    policyVersion: "auth-001.1",
    trustedDeviceId,
    userId: uid,
    active: true,
    revision: trustedDeviceRevision,
  };
  applicationCredentialRows[applicationCredentialId] = {
    schemaVersion: 1,
    policyVersion: "auth-001.1",
    applicationCredentialId,
    churchId: "church-a",
    userId: uid,
    active: true,
    authorizationRevision: applicationCredentialRevision,
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
    deviceId: claims.deviceId ?? null,
  };
  const realtimeUid = `human_${createHash("sha256").update(`${uid}:${applicationCredentialId}`).digest("hex").slice(0, 40)}`;
  return tokenFor(realtimeUid, {
    ...authClaims,
    principalUserId: uid,
    trustedDeviceId,
    trustedDeviceRevision,
    membershipId: `church-a_${uid}`,
    applicationCredentialId,
    applicationCredentialRevision,
    ...claims,
  });
};
const users = {
  admin: humanToken("user-admin", { role: "admin", controllerAccess: "full", servicesAccess: "edit" }),
  full: humanToken("user-full", { role: "member", controllerAccess: "full", servicesAccess: "none", instanceId: "host-full" }),
  trustedHumanDevice: humanToken("user-full", {
    role: "member", controllerAccess: "full", servicesAccess: "none",
    applicationCredentialId: "app-user-full-trusted-device", deviceId: "trusted-human-device-1",
  }),
  view: humanToken("user-view", { controllerAccess: "view", servicesAccess: "none" }),
  music: humanToken("user-music", { controllerAccess: "music", servicesAccess: "none" }),
  none: humanToken("user-none", { controllerAccess: "none", servicesAccess: "none" }),
  board: humanToken("user-board", { controllerAccess: "none", servicesAccess: "none", boardModeration: true }),
  services: humanToken("user-services", { controllerAccess: "none", servicesAccess: "edit" }),
  teams: humanToken("user-teams", { controllerAccess: "none", servicesAccess: "none", teamsAccess: "edit" }),
  revoked: humanToken("user-revoked", { controllerAccess: "full" }),
  stale: humanToken("user-stale", { permissionsRevision: 6, controllerAccess: "full" }),
  mismatchedMembership: humanToken("user-full", { membershipId: "church-a_user-admin", controllerAccess: "full" }),
  invalidClaim: humanToken("user-full", { worshipsyncRealtime: false, controllerAccess: "full" }),
  crossChurch: humanToken("user-full", { churchId: "church-b", controllerAccess: "full" }),
  workstation: tokenFor("workstation_ws-full", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "workstation",
    controllerAccess: "full", servicesAccess: "none", deviceId: "ws-full", deviceRevision: 2,
    instanceId: "host-workstation",
  }),
  revokedWorkstation: tokenFor("workstation_ws-revoked", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "workstation",
    controllerAccess: "full", deviceId: "ws-revoked", deviceRevision: 2,
  }),
  staleWorkstation: tokenFor("workstation_ws-stale", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "workstation",
    controllerAccess: "full", deviceId: "ws-stale", deviceRevision: 2,
  }),
  mismatchedDevice: tokenFor("workstation_ws-other", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "workstation",
    controllerAccess: "full", deviceId: "ws-full", deviceRevision: 2,
  }),
  display: tokenFor("display_display-a", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "display",
    controllerAccess: "view", deviceId: "display-a", deviceRevision: 4,
    outputId: "projector-a", instanceId: "display-session-a",
  }),
  otherDisplay: tokenFor("display_display-b", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "display",
    controllerAccess: "view", deviceId: "display-b", deviceRevision: 1,
    outputId: "projector-b", instanceId: "display-session-b",
  }),
  forgedDisplay: tokenFor("display_display-a", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "display",
    controllerAccess: "full", deviceId: "display-a", deviceRevision: 4,
    outputId: "projector-a", instanceId: "display-session-a",
  }),
};
users.fullSecondCredential = humanToken("user-full", {
  controllerAccess: "full",
  applicationCredentialId: "app-user-full-second",
  instanceId: "host-full-second",
});
users.mismatchedCredentialDevice = tokenFor("user-full", {
  ...authClaims,
  membershipId: "church-a_user-full",
  controllerAccess: "full",
  servicesAccess: "none",
  applicationCredentialId: "app-user-full-trusted-device",
  applicationCredentialRevision: 1,
  deviceId: "another-trusted-device",
  principalUserId: "user-full",
  trustedDeviceId: "another-trusted-device",
  trustedDeviceRevision: 1,
});
trustedDeviceRows["another-trusted-device"] = {
  schemaVersion: 1,
  policyVersion: "auth-001.1",
  trustedDeviceId: "another-trusted-device",
  userId: "user-full",
  active: true,
  revision: 1,
};

const request = async (path, { method = "GET", token, body, headers = {} } = {}) => {
  const url = new URL(`${path.replace(/^\/+|\/+$/g, "")}.json`, baseUrl);
  url.searchParams.set("ns", databaseNamespace);
  if (token) url.searchParams.set("auth", token);
  const response = await fetch(url, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : null; } catch { value = text; }
  return { response, value };
};

const allowed = async (path, options) => {
  const result = await request(path, options);
  assert.equal(result.response.ok, true,
    `expected allow for ${options?.method || "GET"} ${path}, got ${result.response.status}: ${JSON.stringify(result.value)}`);
  return result;
};

const denied = async (path, options) => {
  const result = await request(path, options);
  assert.equal(result.response.ok, false,
    `expected deny for ${options?.method || "GET"} ${path}, unexpectedly got ${result.response.status}`);
};

const put = (path, token, body) => request(path, { method: "PUT", token, body });
const putAllowed = (path, token, body, options = {}) => allowed(path, { method: "PUT", token, body, ...options });
const putDenied = (path, token, body) => denied(path, { method: "PUT", token, body });

const transact = async (path, token, nextValue) => {
  const current = await request(path, { token, headers: { "X-Firebase-ETag": "true" } });
  assert.equal(current.response.ok, true, `transaction read failed for ${path}: ${JSON.stringify(current.value)}`);
  const etag = current.response.headers.get("etag");
  assert.ok(etag, `emulator omitted ETag for ${path}`);
  return putAllowed(path, token, nextValue, { headers: { "if-match": etag } });
};

const transactDenied = async (path, token, nextValue) => {
  const current = await request(path, { token, headers: { "X-Firebase-ETag": "true" } });
  assert.equal(current.response.ok, true, `transaction read failed for ${path}: ${JSON.stringify(current.value)}`);
  const etag = current.response.headers.get("etag");
  assert.ok(etag, `emulator omitted ETag for ${path}`);
  await denied(path, { method: "PUT", token, body: nextValue, headers: { "if-match": etag } });
};

before(async () => {
  await adminDatabase.ref("churches/church-a/authorization").set({
    members: memberRows,
    devices: deviceRows,
    applicationCredentials: applicationCredentialRows,
  });
  await adminDatabase.ref("authorization/trustedDevices").set(trustedDeviceRows);
});

after(async () => {
  await deleteApp(adminApp);
});

test(`${ruleset}: anonymous and malformed identities cannot read or write church state`, async () => {
  await denied("churches/church-a/data/presentation");
  await denied("churches/church-a/data/presentation", { method: "PUT", body: { projectorInfo: { slide: 1 } } });
  await denied("churches/church-a/data/presentation", { token: users.invalidClaim });
  await denied("churches/church-b/data/presentation", { token: users.full });
  await denied("churches/church-b/data/presentation", { method: "PUT", token: users.full, body: { projectorInfo: { slide: 1 } } });
});

if (ruleset === "baseline") {
  test("baseline: supplied parent data write cascades to every child for human/workstation", async () => {
    await allowed("churches/church-a/data", { token: users.none });
    await allowed("churches/church-a/data", {
      method: "PUT", token: users.full,
      body: { presentation: { projectorInfo: { itemId: "slide-1" } }, services: { times: ["10:00"] } },
    });
    await allowed("churches/church-a/data", {
      method: "PATCH", token: users.full,
      body: { "presentation/stream_itemContentBlocked": true, "services/times": ["09:00", "11:00"] },
    });
  });

  test("baseline: display exception writes activeInstances without per-instance ownership", async () => {
    await denied("churches/church-a/data/presentation", { method: "PUT", token: users.display, body: { projectorInfo: {} } });
    await allowed("churches/church-a/data/activeInstances/unrelated-host", {
      method: "PUT", token: users.display, body: { lastActive: new Date().toISOString(), user: "Display" },
    });
    await allowed("churches/church-a/data/activeInstances/another-device", {
      method: "DELETE", token: users.display,
    });
  });
} else {
  test("candidate: revision state blocks inactive members and stale membership/device claims", async () => {
    await denied("churches/church-a/data/presentation", { token: users.revoked });
    await denied("churches/church-a/data/presentation", { token: users.stale });
      await denied("churches/church-a/data/presentation", { token: users.mismatchedMembership });
    await denied("churches/church-a/data/presentation", { token: users.revokedWorkstation });
    await denied("churches/church-a/data/presentation", { token: users.staleWorkstation });
      await denied("churches/church-a/data/presentation", { token: users.mismatchedDevice });
  });

  test("candidate: one application credential can be revoked without invalidating another session", async () => {
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.full });
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.fullSecondCredential });
    await adminDatabase.ref("churches/church-a/authorization/applicationCredentials/app-user-full")
      .update({ active: false, authorizationRevision: 2 });
    await denied("churches/church-a/data/presentation/projectorInfo", { token: users.full });
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.fullSecondCredential });
    await adminDatabase.ref("churches/church-a/authorization/applicationCredentials/app-user-full")
      .update({ active: true, authorizationRevision: 1 });
  });

  test("candidate: restrictive fences deny only the matching credential, membership, trusted device or paired device", async () => {
    const presentationPath = "churches/church-a/data/presentation/projectorInfo";
    const fences = adminDatabase.ref("authorization/restrictiveFences");

    await fences.child("applicationCredential/app-user-full").set({
      active: true, operationId: "fence-credential",
    });
    await denied(presentationPath, { token: users.full });
    await putDenied(presentationPath, users.full, { itemId: "blocked-by-credential-fence" });
    await allowed(presentationPath, { token: users.fullSecondCredential });
    await putAllowed(presentationPath, users.fullSecondCredential, { itemId: "independent-session" });
    await fences.child("applicationCredential/app-user-full").remove();

    await fences.child("membership/church-a_user-full").set({
      active: true, operationId: "fence-membership",
    });
    await denied(presentationPath, { token: users.full });
    await denied(presentationPath, { token: users.fullSecondCredential });
    await putDenied(presentationPath, users.full, { itemId: "blocked-by-membership-fence" });
    await allowed(presentationPath, { token: users.view });
    await putAllowed(presentationPath, users.admin, { itemId: "independent-membership" });
    await fences.child("membership/church-a_user-full").remove();

    await fences.child("trustedDevice/trusted-human-device-1").set({
      active: true, operationId: "fence-trusted-device",
    });
    await denied(presentationPath, { token: users.trustedHumanDevice });
    await putDenied(presentationPath, users.trustedHumanDevice, { itemId: "blocked-by-trusted-device-fence" });
    await allowed(presentationPath, { token: users.full });
    await fences.child("trustedDevice/trusted-human-device-1").remove();

    await fences.child("device/display-a").set({
      active: true, operationId: "fence-display",
    });
    await denied("churches/church-a/data/presentation/outputs/projector-a", { token: users.display });
    await allowed("churches/church-a/data/presentation/outputs/projector-b", { token: users.otherDisplay });
    await fences.child("device/display-a").remove();
    await fences.child("device/ws-full").set({
      active: true, operationId: "fence-workstation",
    });
    await denied(presentationPath, { token: users.workstation });
    await putDenied(presentationPath, users.workstation, { itemId: "blocked-by-device-fence" });
    await putAllowed(presentationPath, users.full, { itemId: "human-still-authorized" });
    await fences.child("device/ws-full").remove();
    await denied("authorization/restrictiveFences", { token: users.full });
    await putDenied("authorization/restrictiveFences", users.full, {});
  });

  test("candidate: a human credential remains bound to its recorded trusted device", async () => {
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.trustedHumanDevice });
    await denied("churches/church-a/data/presentation/projectorInfo", { token: users.mismatchedCredentialDevice });
  });

  test("candidate: presence and readiness writes are owned by the server session", async () => {
    const activePath = "churches/church-a/data/activeInstances/display-session-a";
    await putAllowed(activePath, users.display, {
      hostId: "display-session-a",
      deviceId: "display-a",
      sessionKind: "display",
      serverLastActiveAt: { ".sv": "timestamp" },
    });
    await putDenied("churches/church-a/data/activeInstances/other-session", users.display, {
      hostId: "other-session",
      deviceId: "display-a",
      sessionKind: "display",
      serverLastActiveAt: { ".sv": "timestamp" },
    });
    const readinessPath = "churches/church-a/data/presentation/mediaPreparationReadiness/projector-a/display-a/display-session-a";
    const report = {
      contract: "worshipsync.media-preparation-readiness",
      version: 1,
      outputId: "projector-a",
      deviceId: "display-a",
      sessionId: "display-session-a",
      reportedAt: Date.now(),
      serverReportedAt: { ".sv": "timestamp" },
    };
    await allowed(readinessPath, { method: "DELETE", token: users.display });
    await putAllowed(readinessPath, users.display, report);
    await allowed(readinessPath, { method: "DELETE", token: users.display });
    await denied("churches/church-a/data/presentation/mediaPreparationReadiness/projector-a/display-a/other-session", {
      method: "DELETE", token: users.display,
    });
    await putDenied("churches/church-a/data/presentation/mediaPreparationReadiness/projector-a/display-a/other-session", users.display, {
      ...report,
      sessionId: "other-session",
    });
    await putDenied("churches/church-a/data/presentation/mediaPreparationReadiness/projector-a/display-a/display-session-a", users.display, {
      ...report,
      serverReportedAt: undefined,
    });
  });

  test("candidate: trusted-device revocation blocks only sessions using that device", async () => {
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.trustedHumanDevice });
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.full });
    await adminDatabase.ref("authorization/trustedDevices/trusted-human-device-1")
      .update({ active: false, revision: 2 });
    await denied("churches/church-a/data/presentation/projectorInfo", { token: users.trustedHumanDevice });
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.full });
    await adminDatabase.ref("authorization/trustedDevices/trusted-human-device-1")
      .update({ active: true, revision: 1 });
  });

  test("candidate: stale and expired application credential authority fails closed", async () => {
    const staleId = "app-user-full-stale-revision";
    await adminDatabase.ref(`churches/church-a/authorization/applicationCredentials/${staleId}`).set({
      ...applicationCredentialRows["app-user-full"],
      applicationCredentialId: staleId,
      authorizationRevision: 2,
    });
    const staleCredential = humanToken("user-full", {
      controllerAccess: "full",
      applicationCredentialId: staleId,
      applicationCredentialRevision: 1,
    });
    await denied("churches/church-a/data/presentation/projectorInfo", { token: staleCredential });

    const expiredId = "app-user-full-expired";
    const expiredCredential = humanToken("user-full", {
      controllerAccess: "full",
      applicationCredentialId: expiredId,
    });
    await adminDatabase.ref(`churches/church-a/authorization/applicationCredentials/${expiredId}`)
      .update({ expiresAt: Date.now() - 1 });
    await denied("churches/church-a/data/presentation/projectorInfo", { token: expiredCredential });
  });

  test("candidate: admin and Full retain controller publication while View stays read-only", async () => {
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.admin });
    await allowed("churches/church-a/data/presentation/projectorInfo", {
      method: "PUT", token: users.admin, body: { itemId: "slide-admin", background: "blue" },
    });
    await putAllowed("churches/church-a/data/presentation/outputs/projector-a", users.full, { itemId: "slide-1", itemContentBlocked: false });
    await allowed("churches/church-a/data/presentation", {
      method: "PATCH", token: users.full,
      body: { projectorInfo: { itemId: "slide-2" }, stream_itemContentBlocked: true },
    });
    await allowed("churches/church-a/data/presentation/outputs", {
      method: "PATCH", token: users.full,
      body: { "projector-a/itemId": "slide-3", "monitor-a/itemId": "slide-4" },
    });
    await putDenied("churches/church-a/data/presentation", users.music, { projectorInfo: { itemId: "music-parent-write" } });
    await putAllowed("churches/church-a/data/presentation", users.full, { projectorInfo: { itemId: "full-snapshot" } });
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.view });
    await putDenied("churches/church-a/data/presentation/projectorInfo", users.view, { itemId: "forbidden" });
  });

  test("candidate: Music keeps scoped credit settings but cannot publish live presentation or timers", async () => {
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.music });
    await putDenied("churches/church-a/data/presentation/projectorInfo", users.music, { itemId: "forbidden" });
    await allowed("churches/church-a/data/timers", { token: users.music });
    await putDenied("churches/church-a/data/timers", users.music, [{ id: "timer-1", seconds: 30 }]);
    await putAllowed("churches/church-a/data/credits/transitionScene", users.music, { sceneId: "transition-1" });
    await putDenied("churches/church-a/data/credits/publishedList", users.music, [{ id: "credit-1" }]);
  });

  test("candidate: Controller None, Board-only, Services-only and Teams-only cannot touch Controller state", async () => {
    for (const identity of [users.none, users.board, users.services, users.teams]) {
      await denied("churches/church-a/data/presentation", { token: identity });
      await putDenied("churches/church-a/data/presentation/projectorInfo", identity, { itemId: "forbidden" });
      await denied("churches/church-a/data/timers", { token: identity });
    }
    await allowed("churches/church-a/data/services", { token: users.services });
    await putDenied("churches/church-a/data/services", users.services, { times: ["10:00"] });
  });

  test("candidate: current workstation authorization preserves Full writes and denies revoked devices", async () => {
    await allowed("churches/church-a/data/presentation/projectorInfo", { token: users.workstation });
    await putAllowed("churches/church-a/data/presentation/projectorInfo", users.workstation, { itemId: "workstation-slide" });
    await denied("churches/church-a/data/presentation", { token: users.revokedWorkstation });
  });

  test("candidate: paired display reads only its output projection and cannot write it", async () => {
    await allowed("churches/church-a/data/presentation/outputs/projector-a", { token: users.display });
    await denied("churches/church-a/data/presentation", { token: users.display });
    await denied("churches/church-a/data/presentation/outputs/projector-b", { token: users.display });
    await putDenied("churches/church-a/data/presentation/outputs/projector-a", users.display, { itemId: "forbidden" });
    await allowed("churches/church-a/data/presentation/mediaPreparation/projector-a", { token: users.display });
    await denied("churches/church-a/data/presentation/mediaPreparation/projector-b", { token: users.display });
    await putDenied("churches/church-a/data/credits/publishedList", users.display, [{ id: "credit-1", text: "Thanks" }]);
  });

  test("candidate: readiness reports and active-instance presence are tied to the paired device/session", async () => {
    const readiness = {
      contract: "worshipsync.media-preparation-readiness", version: 1,
      outputId: "projector-a", deviceId: "display-a", sessionId: "display-session-a",
      reportedAt: Date.now(), serverReportedAt: { ".sv": "timestamp" }, manifestRevision: 2, manifestReceivedAt: Date.now(),
      source: "remote-manifest", candidateCount: 0, finiteCandidateCount: 0,
      pendingCacheCount: 0, readyCount: 0, preparingCount: 0, failedCount: 0, errors: [],
    };
    await allowed("churches/church-a/data/presentationReadiness/projector-a", { token: users.full });
    await denied("churches/church-a/data/presentationReadiness/projector-a", { token: users.view });
    await allowed("churches/church-a/data/presentationReadiness/projector-a/display-a/display-session-a", {
      method: "DELETE", token: users.display,
    });
    await putAllowed("churches/church-a/data/presentationReadiness/projector-a/display-a/display-session-a", users.display, readiness);
    await allowed("churches/church-a/data/presentationReadiness/projector-a/display-a/display-session-a", {
      method: "DELETE", token: users.display,
    });
    await denied("churches/church-a/data/presentationReadiness/projector-a/display-b/other-session", {
      method: "DELETE", token: users.display,
    });
    await putDenied("churches/church-a/data/presentationReadiness/projector-a/display-b/other-session", users.display, readiness);
    await putDenied("churches/church-a/data/presentationReadiness/projector-a/display-a/display-session-a", users.full, readiness);
    await denied("churches/church-a/data/presentationReadiness/projector-a", { token: users.display });
    await putAllowed("churches/church-a/data/presentation/mediaPreparationReadiness/projector-a/display-a/display-session-a", users.display, readiness);
    const activeInstance = {
      lastActive: new Date().toISOString(),
      hostId: "display-session-a",
      deviceId: "display-a",
      sessionKind: "display",
      serverLastActiveAt: { ".sv": "timestamp" },
    };
    await allowed("churches/church-a/data/activeInstances/display-session-a", {
      method: "DELETE", token: users.display,
    });
    await putAllowed("churches/church-a/data/activeInstances/display-session-a", users.display, activeInstance);
    await allowed("churches/church-a/data/activeInstances/display-session-a", {
      method: "DELETE", token: users.display,
    });
    await putDenied("churches/church-a/data/activeInstances/unrelated-host", users.display, {
      ...activeInstance,
      hostId: "unrelated-host",
    });
    await denied("churches/church-a/data/activeInstances/display-session-a", { method: "DELETE", token: users.otherDisplay });
    const humanInstance = {
      lastActive: new Date().toISOString(), hostId: "host-full", deviceId: null,
      sessionKind: "human", serverLastActiveAt: { ".sv": "timestamp" },
    };
    await putAllowed("churches/church-a/data/activeInstances/host-full", users.full, humanInstance);
    await putDenied("churches/church-a/data/activeInstances/host-full-second", users.full, {
      ...humanInstance, hostId: "host-full-second",
    });
    await putDenied("churches/church-a/data/activeInstances/unbound-instance", users.view, { lastActive: new Date().toISOString() });
  });

  test("candidate: output registries, monitor settings, timer transactions and overlays keep supported Full paths", async () => {
    await allowed("churches/church-a/data/displayOutputs", { token: users.full });
    await allowed("churches/church-a/data/controllerProfiles", { token: users.full });
    await allowed("churches/church-a/data/monitorSettings", { token: users.full });
    await allowed("churches/church-a/data/timers", { token: users.full });
    await putAllowed("churches/church-a/data/displayOutputs", users.full, { "projector-a": { id: "projector-a", type: "projector" } });
    await putAllowed("churches/church-a/data/controllerProfiles", users.full, { "profile-a": { id: "profile-a", name: "Main" } });
    await transact("churches/church-a/data/monitorSettings", users.full, {
      showClock: true, showTimer: true, clockFontSize: 30, timerFontSize: 24,
      __worshipSyncPublicationSequence: 3,
    });
    await transact("churches/church-a/data/credits", users.full, {
      publicationSequence: 1,
      publishedSequence: 1,
      publishedList: [{ id: "credit-1", heading: "Thanks", text: "Thank you" }],
    });
    await transact("churches/church-a/data/timers", users.full, [{ id: "timer-1", name: "Service", seconds: 45 }]);
    await putAllowed("churches/church-a/data/presentation/outputs/projector-a", users.full, { stream_imageOverlayInfo: { visible: true } });
  });

  test("candidate: collection writes, parent writes and unsafe multi-location changes are denied", async () => {
    await putDenied("churches/church-a/data", users.full, { presentation: { projectorInfo: {} } });
    await putDenied("churches/church-a/data/presentationReadiness", users.full, { "projector-a/display-a/session-a": { candidateCount: 1 } });
    await denied("churches/church-a/authorization", { token: users.full });
    await putDenied("churches/church-a/authorization/members/user-full", users.full, { active: true, permissionsRevision: 99 });
    await putDenied("churches/church-a/authorization/devices/ws-full", users.workstation, { active: true, revision: 99 });
    await putDenied("churches/church-a/authorization/applicationCredentials/app-user-full", users.full, { active: true, authorizationRevision: 99 });
    await denied("churches/church-a/data", {
      method: "PATCH", token: users.full,
      body: { "presentation/projectorInfo/itemId": "slide-1", "authorization/members/user-board/active": true },
    });
    await denied("churches/church-a", {
      method: "PATCH", token: users.full,
      body: {
        "data/presentation/projectorInfo/itemId": "slide-2",
        "authorization/members/user-full/active": false,
      },
    });
  });

  test("candidate: view-only does not gain mutations through child or transaction paths", async () => {
    await transactDenied("churches/church-a/data/monitorSettings", users.view, { showClock: false });
    await denied("churches/church-a/data/presentation", { method: "PATCH", token: users.view, body: { projectorInfo: { itemId: "forbidden" } } });
    await denied("churches/church-a/data/activeInstances", { token: users.display });
  });
}
