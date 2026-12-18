import assert from "node:assert/strict";
import test from "node:test";
import {
  addServicePlanSseClient,
  addTeamsSseClient,
  configureTeamsSseTransport,
  createTeamsSseTransport,
  emitServicePlanEvent,
  emitTeamsEvent,
  removeServicePlanSseClient,
  removeTeamsSseClient,
} from "./teamsSse.js";

const clientFor = () => {
  const writes = [];
  return {
    writes,
    writableEnded: false,
    destroyed: false,
    write(value) { writes.push(String(value)); },
    end() { this.writableEnded = true; },
  };
};

const parseEvents = (client) => client.writes
  .filter((line) => line.startsWith("data: "))
  .map((line) => JSON.parse(line.slice("data: ".length).trim()));

const waitForPending = () => new Promise((resolve) => setImmediate(resolve));

test.afterEach(() => configureTeamsSseTransport());

test("Teams SSE sends only Teams invalidations and never producer payloads", async () => {
  const churchId = "sse-services-projection-test";
  const client = clientFor();
  addTeamsSseClient(churchId, client, { authorize: async () => true });
  try {
    emitTeamsEvent(churchId, "schedule-updated", {
      schedule: { assignments: { private: "data" }, privateNote: "secret" },
    });
    emitTeamsEvent(churchId, "service-plan-updated", {
      planKey: "sunday@2026-10-11",
      servicePlan: { name: "Private plan", sections: [{ name: "Private content" }] },
    });
    emitTeamsEvent(churchId, "service-plan-template-updated", {
      templateId: "template-1",
      template: { name: "Private template", sections: [{ name: "Private content" }] },
    });
    await waitForPending();

    assert.deepEqual(parseEvents(client), [
      { type: "teams-data-changed", scope: "teams" },
    ]);
    assert.equal(JSON.stringify(parseEvents(client)).includes("Private"), false);
    assert.equal(JSON.stringify(parseEvents(client)).includes("assignments"), false);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("a same-instance schedule update exposes only its ID to the authorized Teams stream", async () => {
  const churchId = "sse-targeted-schedule-test";
  const client = clientFor();
  addTeamsSseClient(churchId, client, { authorize: async () => true });
  try {
    emitTeamsEvent(churchId, "schedule-updated", {
      schedule: { scheduleId: "schedule-1", assignments: { private: "data" }, privateNote: "secret" },
    });
    await waitForPending();
    assert.deepEqual(parseEvents(client), [
      { type: "teams-data-changed", scope: "teams", scheduleIds: ["schedule-1"] },
    ]);
    assert.equal(JSON.stringify(parseEvents(client)).includes("private"), false);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("the originating Firestore snapshot does not duplicate its local targeted invalidation", async () => {
  const churchId = "sse-local-revision-dedup-test";
  let snapshotListener;
  let revision = 0;
  const reference = {
    onSnapshot(listener) {
      snapshotListener = listener;
      listener({ exists: true, data: () => ({ teamsRevision: revision, servicePlansRevision: 0, templatesRevision: 0 }) });
      return () => {};
    },
    async set(write) {
      revision += 1;
      snapshotListener({ exists: true, data: () => ({
        teamsRevision: revision,
        servicePlansRevision: 0,
        templatesRevision: 0,
        epoch: write.epoch,
        teamsInstanceId: write.teamsInstanceId,
      }) });
    },
  };
  const transport = createTeamsSseTransport({
    getFirestore: () => ({ collection: () => ({ doc: () => reference }) }),
    coalesceMs: 0,
    onError: () => {},
  });
  const events = [];
  const client = {
    events,
    async deliverProtectedEvent(event) { events.push(event); },
    isClosed: () => false,
  };
  transport.addTeamsSseClient(churchId, client, "teams");
  try {
    transport.emitTeamsEvent(churchId, "schedule-updated", {
      schedule: { scheduleId: "schedule-1" },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      events.filter((event) => event.type === "teams-data-changed"),
      [{ type: "teams-data-changed", scope: "teams", scheduleIds: ["schedule-1"] }],
    );
  } finally {
    transport.removeTeamsSseClient(churchId, client);
  }
});

test("a concurrent write to another family cannot suppress a remote Teams revision", async () => {
  const churchId = "sse-family-origin-test";
  const listeners = new Set();
  const document = { teamsRevision: 0, servicePlansRevision: 0, templatesRevision: 0 };
  let notifyQueued = false;
  const reference = {
    onSnapshot(listener) {
      listeners.add(listener);
      listener({ exists: true, data: () => ({ ...document }) });
      return () => listeners.delete(listener);
    },
    async set(write) {
      for (const key of Object.keys(write)) {
        if (key.endsWith("Revision")) document[key] = (document[key] || 0) + 1;
        else document[key] = write[key];
      }
      if (!notifyQueued) {
        notifyQueued = true;
        setTimeout(() => {
          notifyQueued = false;
          for (const listener of listeners) listener({ exists: true, data: () => ({ ...document }) });
        }, 1);
      }
    },
  };
  const database = { collection: () => ({ doc: () => reference }) };
  const transportA = createTeamsSseTransport({ getFirestore: () => database, coalesceMs: 0, onError: () => {} });
  const transportB = createTeamsSseTransport({ getFirestore: () => database, coalesceMs: 0, onError: () => {} });
  const eventsA = [];
  const eventsB = [];
  const clientA = { async deliverProtectedEvent(event) { eventsA.push(event); }, isClosed: () => false };
  const clientB = { async deliverProtectedEvent(event) { eventsB.push(event); }, isClosed: () => false };
  transportA.addTeamsSseClient(churchId, clientA, "teams");
  transportB.addTeamsSseClient(churchId, clientB, "teams");
  try {
    transportA.emitTeamsEvent(churchId, "schedule-updated", { schedule: { scheduleId: "schedule-1" } });
    transportB.emitServicePlanEvent(churchId, "service-plan-updated", { planKey: "private-plan" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(eventsA.filter((event) => event.type === "teams-data-changed").length, 1);
    assert.deepEqual(
      eventsB.filter((event) => event.type === "teams-data-changed").map((event) => event.revision),
      [1],
    );
  } finally {
    transportA.removeTeamsSseClient(churchId, clientA);
    transportB.removeTeamsSseClient(churchId, clientB);
  }
});

test("Services SSE uses a generic invalidation and never exposes plan identifiers", async () => {
  const churchId = "sse-service-plan-invalidation-test";
  const servicesClient = clientFor();
  const teamsClient = clientFor();
  addServicePlanSseClient(churchId, servicesClient);
  addTeamsSseClient(churchId, teamsClient, { authorize: async () => true });
  try {
    emitServicePlanEvent(churchId, "service-plan-updated", {
      planKey: "sunday@2026-11-01",
      servicePlan: { name: "Private plan", sections: [{ title: "Private item" }] },
      member: { name: "Private member" },
    });
    emitTeamsEvent(churchId, "service-plan-template-updated", { templateId: "private-template" });
    await waitForPending();
    assert.deepEqual(parseEvents(servicesClient), [
      { type: "service-plans-invalidated" },
      { type: "service-plan-templates-invalidated" },
    ]);
    assert.deepEqual(parseEvents(teamsClient), []);
    assert.equal(JSON.stringify(parseEvents(servicesClient)).includes("sunday@"), false);
    assert.equal(JSON.stringify(parseEvents(servicesClient)).includes("Private"), false);
  } finally {
    removeServicePlanSseClient(churchId, servicesClient);
    removeTeamsSseClient(churchId, teamsClient);
  }
});

test("authorization is checked at delivery and revoked subscribers are closed", async () => {
  const churchId = "sse-revoked-subscriber-test";
  const client = clientFor();
  let authorized = true;
  addTeamsSseClient(churchId, client, { authorize: async () => authorized });
  try {
    emitTeamsEvent(churchId, "schedule-updated", { schedule: { secret: true } });
    await waitForPending();
    authorized = false;
    emitTeamsEvent(churchId, "schedule-updated", { schedule: { secret: "new" } });
    await waitForPending();
    assert.deepEqual(parseEvents(client), [
      { type: "teams-data-changed", scope: "teams" },
      { type: "access-revoked" },
    ]);
    assert.equal(client.writableEnded, true);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("authorization lookup failure closes without reporting confirmed revocation", async () => {
  const churchId = "sse-authorization-error-test";
  const client = clientFor();
  configureTeamsSseTransport({ onError: () => {} });
  addTeamsSseClient(churchId, client, {
    authorize: async () => { throw Object.assign(new Error("temporary"), { code: "unavailable" }); },
  });
  try {
    emitTeamsEvent(churchId, "schedule-updated");
    await waitForPending();
    assert.deepEqual(parseEvents(client), []);
    assert.equal(client.writableEnded, true);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("one Firestore listener shares independent revisions across Teams and Services subscribers", async () => {
  const churchId = "sse-family-revision-test";
  const teams = clientFor();
  const services = clientFor();
  let snapshotListener;
  let unsubscribeCount = 0;
  let listenerCount = 0;
  const reference = {
    onSnapshot(listener) {
      listenerCount += 1;
      snapshotListener = listener;
      listener({ exists: false, data: () => undefined });
      return () => { unsubscribeCount += 1; };
    },
  };
  const transport = createTeamsSseTransport({
    getFirestore: () => ({ collection: () => ({ doc: () => reference }) }),
    onError: () => {},
  });
  transport.addTeamsSseClient(churchId, teams, { authorize: async () => true });
  transport.addServicePlanSseClient(churchId, services);
  try {
    assert.equal(listenerCount, 1);
    snapshotListener({
      exists: true,
      data: () => ({ teamsRevision: 2, servicePlansRevision: 4, templatesRevision: 1, epoch: "epoch-1" }),
    });
    await waitForPending();
    assert.ok(parseEvents(teams).some((event) => event.type === "stream-revisions"));
    assert.ok(parseEvents(teams).some((event) => event.type === "teams-data-changed" && event.scope === "teams" && event.revision === 2));
    assert.equal(parseEvents(teams).some((event) => event.type === "teams-data-changed" && event.scope !== "teams"), false);
    assert.deepEqual(parseEvents(services).filter((event) => event.type === "service-plans-invalidated"), [
      { type: "service-plans-invalidated", revision: 4 },
    ]);
    assert.deepEqual(parseEvents(services).filter((event) => event.type === "service-plan-templates-invalidated"), [
      { type: "service-plan-templates-invalidated", revision: 1 },
    ]);
  } finally {
    transport.removeTeamsSseClient(churchId, teams);
    transport.removeServicePlanSseClient(churchId, services);
  }
  assert.equal(unsubscribeCount, 1);
});

test("snapshot jumps preserve every changed family after intermediate updates are missed", async () => {
  const churchId = "sse-missed-revisions-test";
  const teams = clientFor();
  let snapshotListener;
  const reference = {
    onSnapshot(listener) {
      snapshotListener = listener;
      listener({ exists: true, data: () => ({ teamsRevision: 1, servicePlansRevision: 1, templatesRevision: 1, epoch: "a" }) });
      return () => {};
    },
  };
  const transport = createTeamsSseTransport({
    getFirestore: () => ({ collection: () => ({ doc: () => reference }) }),
    onError: () => {},
  });
  transport.addTeamsSseClient(churchId, teams, { authorize: async () => true });
  try {
    snapshotListener({ exists: true, data: () => ({
      teamsRevision: 7,
      servicePlansRevision: 3,
      templatesRevision: 9,
      epoch: "b",
    }) });
    await waitForPending();
    const delivered = parseEvents(teams).filter((event) => event.type === "teams-data-changed");
    assert.deepEqual(delivered.map(({ scope, revision }) => [scope, revision]), [
      ["teams", 7],
    ]);
  } finally {
    transport.removeTeamsSseClient(churchId, teams);
  }
});

test("coalescing writes each affected family once with atomic increment transforms", async (t) => {
  const churchId = "sse-firestore-burst-test";
  const writes = [];
  const firestoreWrites = [];
  const reference = { async set(value, options) { writes.push({ value, options }); } };
  configureTeamsSseTransport({
    getFirestore: () => ({ collection: () => ({ doc: () => reference }) }),
    onError: () => {},
    coalesceMs: 10,
  });
  // Recreate the default transport's configuration using its independently
  // testable factory to observe the coalesced family batch.
  const transport = createTeamsSseTransport({
    getFirestore: () => ({ collection: () => ({ doc: () => reference }) }),
    onError: () => {},
    coalesceMs: 10,
    onFirestoreWrite: (write) => firestoreWrites.push(write),
  });
  const burstStartedAt = performance.now();
  for (let index = 0; index < 100; index += 1) {
    transport.emitTeamsEvent(churchId, index % 3 === 0
      ? "service-plan-template-updated"
      : index % 2
        ? "service-plan-updated"
        : "schedule-updated");
  }
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(writes.length, 1);
  assert.deepEqual(firestoreWrites, [{ churchId, families: ["templates", "service-plans", "teams"] }]);
  assert.equal(writes[0].options.merge, true);
  assert.deepEqual(Object.keys(writes[0].value).filter((key) => key.endsWith("Revision")).sort(), [
    "servicePlansRevision",
    "teamsRevision",
    "templatesRevision",
  ]);
  assert.equal(Object.hasOwn(writes[0].value, "scope"), false);
  assert.equal(Object.hasOwn(writes[0].value, "planKey"), false);
  t.diagnostic(JSON.stringify({
    syncFixture: "100 rapid mixed-family invalidations",
    coalesceWindowMs: 10,
    FirestoreSetWrites: writes.length,
    flushObservedAfterMs: Number((performance.now() - burstStartedAt).toFixed(2)),
    familiesPreserved: firestoreWrites[0].families,
  }));
});

test("a failed Firestore listener recovers without duplicating registrations and cleans up", async () => {
  const churchId = "sse-listener-recovery-test";
  const teams = clientFor();
  const services = clientFor();
  const listeners = [];
  let unsubscribeCount = 0;
  const reference = {
    onSnapshot(next, error) {
      listeners.push({ next, error });
      next({ exists: false, data: () => undefined });
      return () => { unsubscribeCount += 1; };
    },
  };
  const transport = createTeamsSseTransport({
    getFirestore: () => ({ collection: () => ({ doc: () => reference }) }),
    onError: () => {},
    retryBaseMs: 1,
  });
  transport.addTeamsSseClient(churchId, teams, { authorize: async () => true });
  transport.addServicePlanSseClient(churchId, services);
  try {
    assert.equal(listeners.length, 1);
    listeners[0].error(new Error("temporary listener failure"));
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(listeners.length, 2);
    assert.equal(transport.getActiveListenerCount(), 1);
  } finally {
    transport.removeTeamsSseClient(churchId, teams);
    transport.removeServicePlanSseClient(churchId, services);
  }
  assert.equal(transport.getActiveListenerCount(), 0);
  assert.equal(unsubscribeCount, 2);
});
