import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { createTeamsSseTransport } from "./teamsSse.js";

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorHost) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED is set but FIRESTORE_EMULATOR_HOST is missing.");
}

const enabled = Boolean(emulatorHost);
const projectId = process.env.GCLOUD_PROJECT || "demo-worshipsync";
let appCounter = 0;

const waitFor = async (predicate, label, timeoutMs = 8_000) => {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const clientFor = (authorized = true) => {
  const writes = [];
  return {
    writes,
    authorized,
    writableEnded: false,
    destroyed: false,
    write(value) { writes.push(String(value)); },
    end() { this.writableEnded = true; },
  };
};

const eventsFor = (client) => client.writes
  .filter((write) => write.startsWith("data: "))
  .map((write) => JSON.parse(write.slice("data: ".length).trim()));

const createTestServer = () => {
  const app = initializeApp({ projectId }, `teams-sse-emulator-${++appCounter}-${randomUUID()}`);
  return { app, db: getFirestore(app) };
};

const docIdFor = (churchId) => createHash("sha256").update(churchId).digest("hex");

const cleanup = async ({ churchId, apps, transports, subscribers }) => {
  for (const [transport, kind, client] of subscribers) {
    if (kind === "teams") transport.removeTeamsSseClient(churchId, client);
    else transport.removeServicePlanSseClient(churchId, client);
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  await apps[0].db.collection("teamsStreamInvalidations").doc(docIdFor(churchId)).delete().catch(() => {});
  for (const app of apps) await deleteApp(app.app).catch(() => {});
  assert.ok(transports.every((transport) => transport.getActiveListenerCount() === 0));
};

test("two server instances preserve cross-family invalidations, reconnect snapshots, and atomic increments in Firestore", {
  skip: !enabled,
}, async (t) => {
  const churchId = `teams_sse_emulator_${randomUUID().replaceAll("-", "")}`;
  const first = createTestServer();
  const second = createTestServer();
  const firestoreWrites = [[], []];
  const transportA = createTeamsSseTransport({
    getFirestore: () => first.db,
    onError: (_message, error) => t.diagnostic(error?.message || "A stream transport error occurred."),
    coalesceMs: 8,
    onFirestoreWrite: (write) => firestoreWrites[0].push(write),
  });
  const transportB = createTeamsSseTransport({
    getFirestore: () => second.db,
    onError: (_message, error) => t.diagnostic(error?.message || "B stream transport error occurred."),
    coalesceMs: 8,
    onFirestoreWrite: (write) => firestoreWrites[1].push(write),
  });
  const teamsOnA = clientFor();
  const servicesOnA = clientFor();
  const teamsOnB = clientFor();
  const servicesOnB = clientFor();
  const subscribers = [
    [transportA, "teams", teamsOnA],
    [transportA, "services", servicesOnA],
    [transportB, "teams", teamsOnB],
    [transportB, "services", servicesOnB],
  ];
  const apps = [first, second];
  t.after(() => cleanup({ churchId, apps, transports: [transportA, transportB], subscribers }));

  transportA.addTeamsSseClient(churchId, teamsOnA, { authorize: async () => teamsOnA.authorized });
  transportA.addServicePlanSseClient(churchId, servicesOnA);
  transportB.addTeamsSseClient(churchId, teamsOnB, { authorize: async () => teamsOnB.authorized });
  transportB.addServicePlanSseClient(churchId, servicesOnB);
  await waitFor(
    () => eventsFor(teamsOnA).some((event) => event.type === "stream-revisions") &&
      eventsFor(teamsOnB).some((event) => event.type === "stream-revisions"),
    "initial Firestore revision snapshots on both instances",
  );
  for (const client of [teamsOnA, servicesOnA, teamsOnB, servicesOnB]) client.writes.length = 0;

  transportA.emitTeamsEvent(churchId, "schedule-updated", {
    schedule: { scheduleId: "schedule-cross-instance", assignments: { secret: "private" }, privateNote: "never streamed" },
  });
  await waitFor(
    () => eventsFor(teamsOnB).some((event) => event.type === "teams-data-changed" && event.scope === "teams" && event.revision === 1),
    "Teams invalidation from instance A on instance B",
  );

  transportB.emitServicePlanEvent(churchId, "service-plan-updated", {
    planKey: "private-plan-id@2026-12-01",
    servicePlan: { privateNote: "do not replicate" },
  });
  await waitFor(
    () => eventsFor(servicesOnA).some((event) => event.type === "service-plans-invalidated" && event.revision === 1),
    "Services invalidation from instance B on instance A",
  );

  assert.equal(JSON.stringify(eventsFor(servicesOnA)).includes("private-plan-id"), false);
  assert.equal(JSON.stringify(eventsFor(teamsOnA)).includes("privateNote"), false);
  assert.equal(eventsFor(teamsOnA).some((event) => event.scope === "service-plans"), false);
  assert.equal(JSON.stringify(eventsFor(teamsOnB)).includes("assignments"), false);
  assert.deepEqual(
    eventsFor(teamsOnA).find((event) => event.type === "teams-data-changed")?.scheduleIds,
    ["schedule-cross-instance"],
  );
  assert.equal(
    eventsFor(teamsOnB).find((event) => event.type === "teams-data-changed")?.scheduleIds,
    undefined,
  );

  // Concurrent increments on separate server instances must keep both family
  // updates even when Firestore's listeners observe only a combined snapshot.
  transportA.emitTeamsEvent(churchId, "schedule-updated");
  transportB.emitTeamsEvent(churchId, "service-plan-template-updated");
  await waitFor(async () => {
    const document = await first.db.collection("teamsStreamInvalidations").doc(docIdFor(churchId)).get();
    return document.get("teamsRevision") === 2 && document.get("servicePlansRevision") === 1 && document.get("templatesRevision") === 1;
  }, "atomic concurrent family counters");

  // A newly connected server subscriber receives the latest revision state,
  // which lets it recover changes missed while it had no listener.
  transportB.removeTeamsSseClient(churchId, teamsOnB);
  teamsOnB.writes.length = 0;
  transportA.emitTeamsEvent(churchId, "schedule-updated");
  await waitFor(async () => {
    const document = await first.db.collection("teamsStreamInvalidations").doc(docIdFor(churchId)).get();
    return document.get("teamsRevision") === 3;
  }, "missed Teams revision while subscriber disconnected");
  const reconnected = clientFor();
  subscribers.push([transportB, "teams", reconnected]);
  transportB.addTeamsSseClient(churchId, reconnected, { authorize: async () => reconnected.authorized });
  await waitFor(
    () => eventsFor(reconnected).some((event) => event.type === "stream-revisions" && event.revisions.teams === 3),
    "reconnect revision snapshot",
  );

  // Revocation is checked again at delivery on the receiving server.
  reconnected.authorized = false;
  transportA.emitTeamsEvent(churchId, "schedule-updated");
  await waitFor(
    () => eventsFor(reconnected).some((event) => event.type === "access-revoked"),
    "delivery-time revocation",
  );
  assert.equal(eventsFor(reconnected).some((event) => event.type === "teams-data-changed" && event.revision === 4), false);

  // The coalescer should turn a rapid family burst into fewer successful writes
  // while retaining every family in the final document.
  const beforeWrites = firestoreWrites[0].length;
  const burstStartedAt = performance.now();
  for (let index = 0; index < 40; index += 1) {
    transportA.emitTeamsEvent(churchId, index % 3 === 0
      ? "service-plan-template-updated"
      : index % 2
        ? "service-plan-updated"
        : "schedule-updated");
  }
  await waitFor(async () => {
    const document = await first.db.collection("teamsStreamInvalidations").doc(docIdFor(churchId)).get();
    return document.get("teamsRevision") >= 5 && document.get("servicePlansRevision") >= 2 && document.get("templatesRevision") >= 2;
  }, "coalesced family updates");
  const burstWrites = firestoreWrites[0].length - beforeWrites;
  assert.ok(burstWrites < 40);
  assert.deepEqual(
    Object.keys((await first.db.collection("teamsStreamInvalidations").doc(docIdFor(churchId)).get()).data())
      .filter((key) => key.endsWith("Revision")).sort(),
    ["servicePlansRevision", "teamsRevision", "templatesRevision"],
  );
  assert.ok(transportA.getActiveListenerCount() <= 1);
  assert.ok(transportB.getActiveListenerCount() <= 1);
  t.diagnostic(JSON.stringify({
    syncFixture: "2 emulator-backed server instances, 4 concurrent streams, 40 mixed-family events",
    coalesceWindowMs: 8,
    successfulFirestoreSetWrites: burstWrites,
    burstToCheckpointMs: Number((performance.now() - burstStartedAt).toFixed(2)),
    listenersPerInstanceMaximum: 1,
    missedChangeRecoveredOnReconnect: true,
  }));
});

test("Firestore emulator honors atomic FieldValue increment transforms when counters are absent", {
  skip: !enabled,
}, async (t) => {
  const { app, db } = createTestServer();
  const churchId = `teams_sse_atomic_${randomUUID().replaceAll("-", "")}`;
  const reference = db.collection("teamsStreamInvalidations").doc(docIdFor(churchId));
  t.after(async () => {
    await reference.delete().catch(() => {});
    await deleteApp(app).catch(() => {});
  });
  const transport = createTeamsSseTransport({
    getFirestore: () => db,
    onError: () => {},
    coalesceMs: 1,
  });
  transport.emitTeamsEvent(churchId, "schedule-updated");
  transport.emitTeamsEvent(churchId, "service-plan-updated");
  transport.emitTeamsEvent(churchId, "service-plan-template-updated");
  await waitFor(async () => {
    const snapshot = await reference.get();
    return snapshot.get("teamsRevision") === 1 && snapshot.get("servicePlansRevision") === 1 && snapshot.get("templatesRevision") === 1;
  }, "initial independent counters");
  await reference.set({
    teamsRevision: FieldValue.increment(3),
    servicePlansRevision: FieldValue.increment(2),
  }, { merge: true });
  const snapshot = await reference.get();
  assert.equal(snapshot.get("teamsRevision"), 4);
  assert.equal(snapshot.get("servicePlansRevision"), 3);
  assert.equal(snapshot.get("templatesRevision"), 1);
});
