import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test, { after, before } from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import {
  analyzeServicePersistenceMigration,
  migrateServicePersistence,
  releasePreCutoverServiceMigrationLock,
} from "./servicePersistenceMigration.js";

const projectId = process.env.GCLOUD_PROJECT || "demo-worship-sync";
const databaseNamespace = process.env.RTDB_NAMESPACE || `${projectId}-default-rtdb`;
const port = Number(process.env.RTDB_EMULATOR_PORT || 9100);
const requireClient = createRequire(new URL("../client/package.json", import.meta.url));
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
  ["user-services-view", { active: true, permissionsRevision: 7 }],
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
  "display-monitor": { active: true, revision: 1, churchId: "church-a", deviceId: "display-monitor", authUid: "display_display-monitor" },
  "display-stream": { active: true, revision: 1, churchId: "church-a", deviceId: "display-stream", authUid: "display_display-stream" },
  "display-aux": { active: true, revision: 1, churchId: "church-a", deviceId: "display-aux", authUid: "display_display-aux" },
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
const emulatorMockUser = (token) => {
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  const uid = payload.sub;
  const claims = { ...payload };
  ["aud", "iss", "sub", "user_id", "iat", "exp", "auth_time", "firebase"].forEach((key) => delete claims[key]);
  return { sub: uid, ...claims };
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
  servicesViewer: humanToken("user-services-view", { controllerAccess: "none", servicesAccess: "view" }),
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
  monitorDisplay: tokenFor("display_display-monitor", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "display",
    controllerAccess: "view", deviceId: "display-monitor", deviceRevision: 1,
    outputId: "monitor-a", instanceId: "display-session-monitor",
  }),
  streamDisplay: tokenFor("display_display-stream", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "display",
    controllerAccess: "view", deviceId: "display-stream", deviceRevision: 1,
    outputId: "stream-a", instanceId: "display-session-stream",
  }),
  auxDisplay: tokenFor("display_display-aux", {
    worshipsyncRealtime: true, churchId: "church-a", sessionKind: "display",
    controllerAccess: "view", deviceId: "display-aux", deviceRevision: 1,
    outputId: "aux-a", instanceId: "display-session-aux",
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
  test("baseline: legacy service transaction reaches an actual client listener", async () => {
    const legacyPath = "churches/church-a/data/services";
    const serviceId = "legacy-latency-service";
    const app = requireClient("firebase/app").initializeApp({
      projectId,
      databaseURL: `https://${databaseNamespace}.firebaseio.com`,
    }, `legacy-service-listener-${ruleset}`);
    try {
      const {
        connectDatabaseEmulator,
        getDatabase,
        onValue,
        ref,
        runTransaction,
      } = requireClient("firebase/database");
      const database = getDatabase(app);
      connectDatabaseEmulator(database, "127.0.0.1", port, {
        mockUserToken: emulatorMockUser(users.full),
      });
      const overrideDateTimeISO = "2026-12-07T18:00:00.000Z";
      await adminDatabase.ref(legacyPath).set([{
        id: serviceId,
        name: "Legacy latency fixture",
        timerType: "countdown",
        reccurence: "weekly",
        time: "10:00",
        overrideDateTimeISO: null,
      }]);

      let resolveUpdated;
      let didReceiveInitialValue = false;
      const updated = new Promise((resolve) => { resolveUpdated = resolve; });
      const unsubscribe = onValue(ref(database, legacyPath), (snapshot) => {
        const services = snapshot.val();
        if (!didReceiveInitialValue) {
          didReceiveInitialValue = true;
          return;
        }
        if (services?.[0]?.overrideDateTimeISO === overrideDateTimeISO) {
          resolveUpdated(Date.now());
        }
      });
      try {
        await Promise.race([
          new Promise((resolve) => {
            const checkInitial = () => {
              if (didReceiveInitialValue) resolve();
              else setTimeout(checkInitial, 10);
            };
            checkInitial();
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Legacy service listener did not initialize.")), 5000)),
        ]);
        const startedAt = Date.now();
        await runTransaction(ref(database, legacyPath), (current) => {
          if (!Array.isArray(current)) return current;
          return current.map((service) => service.id === serviceId
            ? { ...service, overrideDateTimeISO }
            : service,
          );
        }, { applyLocally: false });
        const updatedAt = await Promise.race([
          updated,
          new Promise((_, reject) => setTimeout(() => reject(new Error("Legacy service listener did not receive the transaction.")), 5000)),
        ]);
        const latencyMs = updatedAt - startedAt;
        assert.ok(latencyMs < 5000);
        console.log(`service-time legacy emulator listener latency: ${latencyMs} ms`);
      } finally {
        unsubscribe();
      }
    } finally {
      await adminDatabase.ref(legacyPath).remove();
      await requireClient("firebase/app").deleteApp(app);
    }
  });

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

  test("candidate: service planning and runtime paths enforce independent roles and output-safe reads", async () => {
    const root = "churches/church-a/data";
    const serviceId = "auth-split-service";
    const definitionPath = `${root}/serviceDefinitions/${serviceId}`;
    const detailsPath = `${root}/servicePlanningDetails/${serviceId}`;
    const runtimePath = `${root}/serviceRuntime/${serviceId}`;
    const definition = {
      id: serviceId, name: "Sunday", timerType: "countdown", reccurence: "weekly",
      dayOfWeek: 0, time: "10:00", revision: 1, generation: 1,
      updatedAt: "2026-12-07T10:00:00.000Z",
    };
    const details = {
      id: serviceId, serviceGroupId: "combined-a", positionRequirements: [],
      revision: 1, updatedAt: "2026-12-07T10:00:00.000Z",
    };
    const runtime = {
      serviceId, revision: 1, updatedAt: "2026-12-07T10:00:00.000Z",
      appearance: { color: "#123456", shouldShowName: true },
      timing: { overrideDateTimeISO: "2026-12-07T15:30:00.000Z", definitionGeneration: 1 },
    };
    await adminDatabase.ref(definitionPath).set(definition);
    await adminDatabase.ref(detailsPath).set(details);
    await adminDatabase.ref(runtimePath).set(runtime);

    await allowed(`${root}/servicePersistence/protocolVersion`, { token: users.services });
    await allowed(`${root}/serviceDefinitions`, { token: users.servicesViewer });
    await allowed(detailsPath, { token: users.servicesViewer });
    await allowed(runtimePath, { token: users.servicesViewer });
    await allowed(`${root}/serviceDefinitions`, { token: users.full });
    await allowed(`${root}/serviceRuntime`, { token: users.music });
    await denied(detailsPath, { token: users.full });
    await denied(detailsPath, { token: users.music });
    await denied(detailsPath, { token: users.display });
    await allowed(`${root}/serviceDefinitions`, { token: users.display });
    await allowed(`${root}/serviceRuntime`, { token: users.display });
    await allowed(`${root}/servicePersistence/protocolVersion`, { token: users.display });

    await putAllowed(definitionPath, users.services, {
      ...definition, name: "Sunday Updated", revision: 2,
    });
    await putDenied(definitionPath, users.full, {
      ...definition, name: "Controller definition write", revision: 2,
    });
    await putDenied(detailsPath, users.full, {
      ...details, serviceGroupId: "controller-group", revision: 2,
    });
    await putDenied(runtimePath, users.services, {
      ...runtime, revision: 2,
      timing: { ...runtime.timing, overrideDateTimeISO: "2026-12-07T16:00:00.000Z" },
    });
    await putDenied(definitionPath, users.servicesViewer, {
      ...definition, name: "View-only write", revision: 2,
    });
    await putAllowed(runtimePath, users.full, {
      ...runtime, revision: 2,
      timing: { ...runtime.timing, overrideDateTimeISO: "2026-12-07T16:00:00.000Z" },
    });
    await putAllowed(runtimePath, users.music, {
      ...runtime, revision: 3,
      timing: { ...runtime.timing, overrideDateTimeISO: "2026-12-07T16:15:00.000Z" },
    });
    await putAllowed(runtimePath, users.workstation, {
      ...runtime, revision: 4,
      timing: { ...runtime.timing, overrideDateTimeISO: "2026-12-07T16:30:00.000Z" },
    });
    await putDenied(detailsPath, users.workstation, {
      ...details, serviceGroupId: "workstation-group", revision: 2,
    });
    await putDenied(runtimePath, users.display, {
      ...runtime, revision: 2,
    });
    await putDenied(definitionPath, users.services, {
      ...definition, name: "Stale Revision", revision: 1,
    });
    await putDenied(definitionPath, users.services, {
      ...definition, name: "Unknown Field", revision: 2, controllerOnly: true,
    });
    await putDenied(runtimePath, users.full, {
      ...runtime, revision: 5,
      appearance: { ...runtime.appearance, planningCenterServiceTypeId: "forbidden" },
    });
    await putDenied(runtimePath, users.music, {
      ...runtime, revision: 1,
    });
    const archivedDefinition = {
      ...definition,
      name: "Sunday Updated",
      archivedAt: "2026-12-07T12:00:00.000Z",
      revision: 3,
      generation: 2,
    };
    await putAllowed(definitionPath, users.services, archivedDefinition);
    await putDenied(runtimePath, users.music, {
      ...runtime,
      revision: 5,
    });
    await putAllowed(definitionPath, users.services, {
      ...archivedDefinition,
      archivedAt: null,
      revision: 4,
      generation: 3,
    });
    await putAllowed(runtimePath, users.music, {
      ...runtime,
      revision: 5,
      timing: { ...runtime.timing, definitionGeneration: 3 },
    });

    // Exercise the actual Firebase client transaction used by legacy service
    // persistence before v1 is enabled; the candidate lock below then fences
    // that path during migration and the v1 marker retires it afterward.
    {
      const { initializeApp: initializeTransactionApp, deleteApp: deleteTransactionApp } = requireClient("firebase/app");
      const transactionApp = initializeTransactionApp({
        projectId,
        databaseURL: `https://${databaseNamespace}.firebaseio.com`,
      }, `service-transaction-client-${ruleset}`);
      try {
        const { connectDatabaseEmulator, getDatabase, ref, runTransaction } = requireClient("firebase/database");
        const transactionDatabase = getDatabase(transactionApp);
        connectDatabaseEmulator(transactionDatabase, "127.0.0.1", port, { mockUserToken: users.admin });
        const legacyServicesPath = `${root}/services`;
        await adminDatabase.ref(legacyServicesPath).set([{
          id: "legacy-client-transaction", name: "Before transaction",
          timerType: "countdown", reccurence: "one_time",
        }]);
        const transactionResult = await runTransaction(
          ref(transactionDatabase, legacyServicesPath),
          (current) => Array.isArray(current)
            ? current.map((service) => service.id === "legacy-client-transaction"
              ? { ...service, name: "After client transaction" }
              : service)
            : current,
        );
        assert.equal(transactionResult.committed, true, "authorized legacy client transaction should commit before cutover");
        assert.equal((await adminDatabase.ref(legacyServicesPath).get()).val()[0].name, "After client transaction");
      } finally {
        await deleteTransactionApp(transactionApp);
      }
    }

    await denied("churches/church-b/data/serviceDefinitions", { token: users.full });
    await denied(definitionPath, { token: users.revoked });
    await denied(definitionPath, { token: users.stale });
    await denied(definitionPath, { token: users.crossChurch });

    const multiLocation = await request("churches/church-a", {
      method: "PATCH",
      token: users.services,
      body: {
        "data/serviceDefinitions/auth-split-service/name": "Must remain unchanged",
        "data/serviceDefinitions/auth-split-service/revision": 3,
        "data/serviceRuntime/auth-split-service/revision": 3,
        "data/serviceRuntime/auth-split-service/timing/overrideDateTimeISO": "2026-12-07T17:00:00.000Z",
      },
    });
    assert.equal(multiLocation.response.ok, false, "mixed planning/runtime update must fail atomically");
    assert.equal((await adminDatabase.ref(definitionPath).get()).val().name, "Sunday Updated");

    await adminDatabase.ref(`${root}/servicePersistence/migrationState`).set({
      status: "in-progress", migrationId: "test-lock", sourceHash: "test-lock",
    });
    await putDenied(`${root}/services`, users.admin, [{ id: "legacy", name: "blocked" }]);
    await adminDatabase.ref(`${root}/servicePersistence/migrationState`).remove();
    await adminDatabase.ref(`${root}/servicePersistence/protocolVersion`).set(1);
    await denied(`${root}/services`, { token: users.admin });
    await putDenied(`${root}/services`, users.admin, [{ id: "stale-client", name: "blocked" }]);

    // Split-v1 combined-service edits persist several planning records in one
    // Firebase client update. Exercise that exact multi-location shape after
    // the protocol marker has retired the legacy collection.
    {
      const { initializeApp: initializePlanningApp, deleteApp: deletePlanningApp } = requireClient("firebase/app");
      const planningApp = initializePlanningApp({
        projectId,
        databaseURL: `https://${databaseNamespace}.firebaseio.com`,
      }, `service-planning-client-${ruleset}`);
      try {
        const { connectDatabaseEmulator, getDatabase, ref, update } = requireClient("firebase/database");
        const planningDatabase = getDatabase(planningApp);
        connectDatabaseEmulator(planningDatabase, "127.0.0.1", port, { mockUserToken: users.services });
        const partnerId = "auth-split-partner";
        const updatedAt = "2026-12-07T16:45:00.000Z";
        await update(ref(planningDatabase, "churches/church-a"), {
          [`data/servicePlanningDetails/${serviceId}`]: {
            ...details,
            serviceGroupId: "combined-b",
            revision: 2,
            updatedAt,
          },
          [`data/servicePlanningDetails/${partnerId}`]: {
            id: partnerId,
            serviceGroupId: "combined-b",
            positionRequirements: [],
            revision: 1,
            updatedAt,
          },
        });
        assert.equal((await adminDatabase.ref(detailsPath).get()).val().serviceGroupId, "combined-b");
        assert.equal((await adminDatabase.ref(`${root}/servicePlanningDetails/${partnerId}`).get()).val().serviceGroupId, "combined-b");
      } finally {
        await deletePlanningApp(planningApp);
      }
    }

    const { deleteApp, initializeApp: initializeClientApp } = requireClient("firebase/app");
    const outputDisplaySessions = [
      { output: "Projector", token: users.display },
      { output: "Monitor", token: users.monitorDisplay },
      { output: "Stream", token: users.streamDisplay },
      { output: "Aux", token: users.auxDisplay },
    ];
    const clientServiceApps = outputDisplaySessions.map(({ output }) => initializeClientApp({
      projectId,
      databaseURL: `https://${databaseNamespace}.firebaseio.com`,
    }, `service-${output.toLowerCase()}-client-${ruleset}`));
    const clientControllerApp = initializeClientApp({
      projectId,
      databaseURL: `https://${databaseNamespace}.firebaseio.com`,
    }, `service-controller-client-${ruleset}`);
    try {
      const { connectDatabaseEmulator, get, getDatabase, ref, runTransaction, update } = requireClient("firebase/database");
      const { subscribeServiceTimesRealtime } = await import("../client/src/utils/serviceTimesRealtime.ts");
      const outputDisplayClients = outputDisplaySessions.map(({ output, token }, index) => {
        const db = getDatabase(clientServiceApps[index]);
        connectDatabaseEmulator(db, "127.0.0.1", port, { mockUserToken: token });
        return { output, db };
      });
      const controllerDatabase = getDatabase(clientControllerApp);
      connectDatabaseEmulator(controllerDatabase, "127.0.0.1", port, {
        mockUserToken: emulatorMockUser(users.full),
      });

      let expectedOverride;
      let resolveControllerInitial;
      let resolveControllerUpdated;
      const controllerInitialPromise = new Promise((resolve) => { resolveControllerInitial = resolve; });
      const controllerUpdatedPromise = new Promise((resolve) => { resolveControllerUpdated = resolve; });
      const displaySubscriptions = outputDisplayClients.map(({ output, db }) => {
        let resolveInitial;
        let resolveUpdated;
        const initialPromise = new Promise((resolve) => { resolveInitial = resolve; });
        const updatedPromise = new Promise((resolve) => { resolveUpdated = resolve; });
        const stop = subscribeServiceTimesRealtime({
          db,
          churchId: "church-a",
          reader: "paired-display",
          onServices: (services) => {
            if (resolveInitial) {
              resolveInitial(services);
              resolveInitial = undefined;
            }
            if (expectedOverride && services[0]?.overrideDateTimeISO === expectedOverride) {
              resolveUpdated(services);
            }
          },
        });
        return { output, db, initialPromise, updatedPromise, stop };
      });
      const stopControllerListening = subscribeServiceTimesRealtime({
        db: controllerDatabase,
        churchId: "church-a",
        reader: "operational",
        onServices: (services) => {
          if (resolveControllerInitial) {
            resolveControllerInitial(services);
            resolveControllerInitial = undefined;
          }
          if (expectedOverride && services[0]?.overrideDateTimeISO === expectedOverride) {
            resolveControllerUpdated(services);
          }
        },
      });
      const initialProjections = await Promise.all(displaySubscriptions.map(async ({ output, initialPromise }) =>
        Promise.race([
          initialPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error(`${output} did not receive its service projection.`)), 5000)),
        ]),
      ));
      const controllerProjection = await Promise.race([
        controllerInitialPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("Controller-only operator did not receive its operational service projection.")), 5000)),
      ]);
      initialProjections.forEach((services) => {
        assert.equal(services[0].id, serviceId);
        assert.equal(services[0].name, "Sunday Updated");
        assert.equal(services[0].serviceGroupId, undefined);
        assert.equal(services[0].positionRequirements, undefined);
        assert.equal(services[0].planningCenterServiceTypeId, undefined);
      });
      assert.equal(controllerProjection[0].id, serviceId);
      assert.equal(controllerProjection[0].name, "Sunday Updated");
      assert.equal(controllerProjection[0].color, "#123456");
      assert.equal(controllerProjection[0].serviceGroupId, undefined);
      assert.equal(controllerProjection[0].positionRequirements, undefined);
      await Promise.all(displaySubscriptions.map(({ db }) =>
        assert.rejects(get(ref(db, detailsPath)), /permission[_ ]denied/i),
      ));
      await assert.rejects(get(ref(controllerDatabase, detailsPath)), /permission[_ ]denied/i);

      const nextOverride = "2026-12-07T17:30:00.000Z";
      expectedOverride = nextOverride;
      const latencyStartedAt = Date.now();
      const currentRuntime = (await get(ref(controllerDatabase, runtimePath))).val();
      await update(ref(controllerDatabase, "churches/church-a"), {
        [`data/serviceRuntime/${serviceId}`]: {
          ...currentRuntime,
          revision: currentRuntime.revision + 1,
          updatedAt: "2026-12-07T17:30:00.000Z",
          timing: {
            ...currentRuntime.timing,
            overrideDateTimeISO: nextOverride,
            definitionGeneration: 3,
          },
        },
      });
      const updatedProjections = await Promise.all(displaySubscriptions.map(async ({ output, updatedPromise }) =>
        Promise.race([
          updatedPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error(`${output} did not receive a runtime update.`)), 5000)),
        ]),
      ));
      const controllerUpdatedProjection = await Promise.race([
        controllerUpdatedPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("Controller-only operator did not receive a runtime update.")), 5000)),
      ]);
      const emulatorLatencyMs = Date.now() - latencyStartedAt;
      updatedProjections.forEach((services) => assert.equal(services[0].overrideDateTimeISO, nextOverride));
      assert.equal(controllerUpdatedProjection[0].overrideDateTimeISO, nextOverride);
      assert.ok(emulatorLatencyMs < 5000);
      console.log(`service-time runtime emulator listener latency: ${emulatorLatencyMs} ms`);
      displaySubscriptions.forEach(({ stop }) => stop());
      stopControllerListening();
    } finally {
      await Promise.all(clientServiceApps.map((app) => deleteApp(app)));
      await deleteApp(clientControllerApp);
    }
  });

  test("candidate: service migration detects malformed rows, resumes, verifies parity and supports empty churches", async () => {
    const churchId = "service-migration-emulator";
    const data = `churches/${churchId}/data`;
    const legacy = [
      {
        id: "early", name: "Early Service", timerType: "countdown", reccurence: "weekly",
        dayOfWeek: 0, time: "09:00", serviceGroupId: "combined", positionRequirements: [],
        color: "#002244", background: "dark", position: "top", nameFontSize: 14,
        timeFontSize: 28, shouldShowName: false,
        overrideDateTimeISO: "2026-12-07T15:30:00.000Z", createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "late", name: "Late Service", timerType: "countdown", reccurence: "weekly",
        dayOfWeek: 0, time: "11:00", serviceGroupId: "combined", positionRequirements: [],
      },
    ];
    const malformed = analyzeServicePersistenceMigration([
      legacy[0], legacy[0], { ...legacy[1], extraField: true },
    ], "2026-12-07T00:00:00.000Z");
    assert.equal(malformed.errors.length, 2);
    await adminDatabase.ref(`${data}/services`).set(legacy);
    const dryRun = await migrateServicePersistence({
      database: adminDatabase, churchId, dryRun: true,
      now: () => "2026-12-07T12:00:00.000Z",
    });
    assert.equal(dryRun.status, "dry-run");
    assert.equal(dryRun.count, 2);
    assert.equal(dryRun.runtimeRecords, 1);
    assert.equal((await adminDatabase.ref(`${data}/servicePersistence/protocolVersion`).get()).val(), null);

    const legacyFromEmulator = (await adminDatabase.ref(`${data}/services`).get()).val();
    const sourceHash = analyzeServicePersistenceMigration(
      legacyFromEmulator,
      "2026-12-07T12:00:00.000Z",
    ).sourceHash;
    assert.equal(dryRun.sourceHash, sourceHash);
    await adminDatabase.ref(`${data}/servicePersistence/migrationState`).set({
      status: "in-progress", migrationId: `service-v1-${sourceHash.slice(0, 20)}`,
      sourceHash, startedAt: "2026-12-07T12:00:00.000Z",
    });
    await adminDatabase.ref(`${data}/serviceDefinitions/early`).set({
      id: "early", name: "Early Service", timerType: "countdown", reccurence: "weekly",
      dayOfWeek: 0, time: "09:00", createdAt: "2026-01-01T00:00:00.000Z",
      revision: 1, generation: 1, updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const applied = await migrateServicePersistence({
      database: adminDatabase, churchId, dryRun: false, resume: true,
      now: () => "2026-12-07T12:01:00.000Z",
    });
    assert.equal(applied.status, "complete");
    assert.equal(applied.protocolVersion, 1);
    assert.equal((await adminDatabase.ref(`${data}/serviceDefinitions/early`).get()).val().name, "Early Service");
    assert.equal((await adminDatabase.ref(`${data}/servicePlanningDetails/early`).get()).val().serviceGroupId, "combined");
    assert.equal((await adminDatabase.ref(`${data}/serviceRuntime/early`).get()).val().timing.overrideDateTimeISO, legacy[0].overrideDateTimeISO);
    assert.equal((await adminDatabase.ref(`${data}/serviceRuntime/early`).get()).val().appearance.shouldShowName, false);
    assert.equal((await adminDatabase.ref(`${data}/serviceRuntime/early`).get()).val().timing.definitionGeneration, 1);
    assert.equal((await adminDatabase.ref(`${data}/servicePersistence/migrationState/status`).get()).val(), "complete");
    const repeated = await migrateServicePersistence({ database: adminDatabase, churchId, dryRun: false });
    assert.equal(repeated.status, "already-enabled");
    assert.equal(repeated.parityVerified, true);
    await adminDatabase.ref(`${data}/servicePlanningDetails/early`).update({
      serviceGroupId: "post-cutover-group",
      revision: 2,
    });
    await adminDatabase.ref(`${data}/serviceRuntime/early`).update({
      revision: 2,
      timing: {
        overrideDateTimeISO: "2026-12-07T18:30:00.000Z",
        definitionGeneration: 1,
      },
    });
    const repeatedAfterV1Edits = await migrateServicePersistence({
      database: adminDatabase,
      churchId,
      dryRun: false,
    });
    assert.equal(repeatedAfterV1Edits.status, "already-enabled");
    assert.equal((await adminDatabase.ref(`${data}/servicePlanningDetails/early`).get()).val().serviceGroupId, "post-cutover-group");
    assert.equal((await adminDatabase.ref(`${data}/serviceRuntime/early`).get()).val().timing.overrideDateTimeISO, "2026-12-07T18:30:00.000Z");

    const interruptedCompletionChurchId = "service-migration-v1-interrupted-completion-emulator";
    const interruptedData = `churches/${interruptedCompletionChurchId}/data`;
    const interruptedPlan = analyzeServicePersistenceMigration([], "2026-12-07T14:00:00.000Z");
    const interruptedState = {
      status: "in-progress",
      migrationId: interruptedPlan.migrationId,
      sourceHash: interruptedPlan.sourceHash,
      serviceCount: 0,
      startedAt: "2026-12-07T14:00:00.000Z",
    };
    await adminDatabase.ref(`${interruptedData}/servicePersistence/protocolVersion`).set(1);
    await adminDatabase.ref(`${interruptedData}/servicePersistence/migrationState`).set(interruptedState);
    const interruptedDryRun = await migrateServicePersistence({
      database: adminDatabase,
      churchId: interruptedCompletionChurchId,
      dryRun: true,
    });
    assert.equal(interruptedDryRun.status, "already-enabled");
    assert.equal(interruptedDryRun.dryRun, true);
    assert.deepEqual(
      (await adminDatabase.ref(`${interruptedData}/servicePersistence/migrationState`).get()).val(),
      interruptedState,
    );

    const rollbackChurchId = "service-migration-rollback-emulator";
    const rollbackData = `churches/${rollbackChurchId}/data`;
    const rollbackSource = [{
      id: "rollback-service", name: "Rollback Service", timerType: "countdown",
      reccurence: "weekly", dayOfWeek: 0, time: "10:00",
    }];
    await adminDatabase.ref(`${rollbackData}/services`).set(rollbackSource);
    const storedRollbackSource = (await adminDatabase.ref(`${rollbackData}/services`).get()).val();
    const rollbackPlan = analyzeServicePersistenceMigration(storedRollbackSource, "2026-12-07T13:00:00.000Z");
    await adminDatabase.ref(`${rollbackData}/servicePersistence/migrationState`).set({
      status: "in-progress", migrationId: rollbackPlan.migrationId,
      sourceHash: rollbackPlan.sourceHash, startedAt: "2026-12-07T13:00:00.000Z",
    });
    await adminDatabase.ref(`${rollbackData}/serviceDefinitions/rollback-service`)
      .set(rollbackPlan.definitions["rollback-service"]);
    const released = await releasePreCutoverServiceMigrationLock({
      database: adminDatabase, churchId: rollbackChurchId,
    });
    assert.equal(released.status, "pre-cutover-lock-released");
    assert.equal((await adminDatabase.ref(`${rollbackData}/serviceDefinitions`).get()).val(), null);
    assert.equal((await adminDatabase.ref(`${rollbackData}/servicePersistence/migrationState`).get()).val(), null);
    assert.deepEqual((await adminDatabase.ref(`${rollbackData}/services`).get()).val(), storedRollbackSource);

    const emptyChurchId = "service-migration-empty-emulator";
    const empty = await migrateServicePersistence({ database: adminDatabase, churchId: emptyChurchId, dryRun: false });
    assert.equal(empty.status, "complete");
    assert.equal(empty.count, 0);
    assert.equal((await adminDatabase.ref(`churches/${emptyChurchId}/data/servicePersistence/protocolVersion`).get()).val(), 1);
  });
}
