import assert from "node:assert/strict";
import test from "node:test";
import {
  addServicePlanSseClient,
  addTeamsSseClient,
  configureTeamsSseTransport,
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

test("Teams SSE sends minimal scoped invalidations, never producer payloads", async () => {
  const churchId = "sse-services-projection-test";
  const client = clientFor();
  addTeamsSseClient(churchId, client, { authorize: async () => true });
  try {
    emitTeamsEvent(churchId, "schedule-updated", {
      schedule: { assignments: { private: "data" }, privateNote: "secret" },
    });
    emitTeamsEvent(churchId, "service-plan-updated", {
      planKey: "sunday@2026-10-11",
      saveOperationId: "operation-1",
      servicePlan: { name: "Private plan", sections: [{ name: "Private content" }] },
    });
    emitTeamsEvent(churchId, "service-plan-template-updated", {
      templateId: "template-1",
      template: { name: "Private template", sections: [{ name: "Private content" }] },
    });
    await waitForPending();

    assert.deepEqual(parseEvents(client), [
      { type: "teams-data-changed", scope: "teams" },
      { type: "teams-data-changed", scope: "all" },
    ]);
    assert.equal(JSON.stringify(parseEvents(client)).includes("Private"), false);
    assert.equal(JSON.stringify(parseEvents(client)).includes("assignments"), false);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("Services plan SSE retains its narrow plan-key contract", async () => {
  const churchId = "sse-service-plan-invalidation-test";
  const servicesClient = clientFor();
  const teamsClient = clientFor();
  addServicePlanSseClient(churchId, servicesClient);
  addTeamsSseClient(churchId, teamsClient, { authorize: async () => true });
  try {
    emitServicePlanEvent(churchId, "service-plan-updated", {
      planKey: "sunday@2026-11-01",
      saveOperationId: "operation-1",
      servicePlan: { name: "Private plan", sections: [{ title: "Private item" }] },
      member: { name: "Private member" },
    });
    await waitForPending();
    assert.deepEqual(parseEvents(servicesClient), [{
      type: "service-plan-updated",
      planKey: "sunday@2026-11-01",
    }]);
    assert.deepEqual(parseEvents(teamsClient), [{
      type: "teams-data-changed",
      scope: "service-plans",
    }]);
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

test("authorization lookup failure fails closed", async () => {
  const churchId = "sse-authorization-error-test";
  const client = clientFor();
  configureTeamsSseTransport({ onError: () => {} });
  addTeamsSseClient(churchId, client, {
    authorize: async () => { throw new Error("Firestore unavailable"); },
  });
  try {
    emitTeamsEvent(churchId, "schedule-updated");
    await waitForPending();
    assert.deepEqual(parseEvents(client), [{ type: "access-revoked" }]);
    assert.equal(client.writableEnded, true);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("multiple events during an auth check are coalesced to a safe refresh scope", async () => {
  const churchId = "sse-coalesced-auth-check-test";
  const client = clientFor();
  let release;
  let authCalls = 0;
  addTeamsSseClient(churchId, client, {
    authorize: async () => {
      authCalls += 1;
      if (authCalls === 1) await new Promise((resolve) => { release = resolve; });
      return true;
    },
  });
  try {
    emitTeamsEvent(churchId, "schedule-updated");
    emitTeamsEvent(churchId, "service-plan-updated");
    release();
    await waitForPending();
    await waitForPending();
    assert.deepEqual(parseEvents(client), [
      { type: "teams-data-changed", scope: "teams" },
      { type: "teams-data-changed", scope: "service-plans" },
    ]);
    assert.equal(authCalls, 2);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
});

test("Firestore revision listener forwards opaque changes from another instance", async () => {
  const churchId = "sse-cross-instance-test";
  const client = clientFor();
  let snapshotListener;
  let unsubscribed = false;
  const database = {
    collection() {
      return {
        doc() {
          return {
            onSnapshot(listener) {
              snapshotListener = listener;
              listener({ exists: false, data: () => undefined });
              return () => { unsubscribed = true; };
            },
          };
        },
      };
    },
  };
  configureTeamsSseTransport({ getFirestore: () => database });
  addTeamsSseClient(churchId, client, { authorize: async () => true });
  try {
    snapshotListener({
      exists: true,
      data: () => ({ revision: 1, instanceId: "another-server" }),
    });
    await waitForPending();
    assert.deepEqual(parseEvents(client), [
      { type: "teams-data-changed", scope: "all" },
    ]);
  } finally {
    removeTeamsSseClient(churchId, client);
  }
  assert.equal(unsubscribed, true);
});

test("a burst of local changes coalesces to one cross-instance Firestore revision", async () => {
  const churchId = "sse-firestore-burst-test";
  let transactions = 0;
  let saved = null;
  const database = {
    collection() {
      return {
        doc() {
          const reference = {};
          return reference;
        },
      };
    },
    async runTransaction(operation) {
      transactions += 1;
      return operation({
        async get() { return { data: () => saved }; },
        set(_reference, value) { saved = value; },
      });
    },
  };
  configureTeamsSseTransport({
    getFirestore: () => database,
    onError: () => {},
    coalesceMs: 10,
  });
  for (let index = 0; index < 100; index += 1) {
    emitTeamsEvent(churchId, index % 2 ? "service-plan-updated" : "schedule-updated", {
      privatePayload: `redacted-${index}`,
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(transactions, 1);
  assert.equal(saved.revision, 1);
  assert.equal(saved.scope, "all");
  assert.equal(Object.hasOwn(saved, "privatePayload"), false);
});
