import assert from "node:assert/strict";
import test from "node:test";
import { createRealtimeStaleDataCleanup } from "./realtimeStaleDataCleanup.js";

const makeRealtimeDatabase = (initial = {}, { beforeTransaction = () => {} } = {}) => {
  const data = structuredClone(initial);
  const read = (path) => path.split("/").filter(Boolean).reduce((current, key) => current?.[key], data) ?? null;
  const remove = (path) => {
    const segments = path.split("/").filter(Boolean);
    const leaf = segments.pop();
    const parent = segments.reduce((current, key) => current?.[key], data);
    if (parent && leaf) delete parent[leaf];
  };
  const ref = (path) => {
    let orderField = null;
    let lower = -Infinity;
    let upper = Infinity;
    let limit = Infinity;
    let afterKey = null;
    let orderByKey = false;
    const query = {
      orderByChild(field) { orderField = field; return query; },
      orderByKey() { orderByKey = true; return query; },
      startAt(value) { lower = value; return query; },
      startAfter(value) { afterKey = value; return query; },
      endAt(value) { upper = value; return query; },
      limitToFirst(value) { limit = value; return query; },
      async get() {
        let value = read(path);
        if (orderField && value && typeof value === "object") {
          value = Object.fromEntries(Object.entries(value)
            .filter(([, child]) => child?.[orderField] >= lower && child?.[orderField] <= upper)
            .slice(0, limit));
        } else if (orderByKey && value && typeof value === "object") {
          value = Object.fromEntries(Object.entries(value)
            .sort(([left], [right]) => left.localeCompare(right))
            .filter(([key]) => afterKey === null || key > afterKey)
            .slice(0, limit));
        } else if (limit !== Infinity && value && typeof value === "object") {
          value = Object.fromEntries(Object.entries(value).slice(0, limit));
        }
        return { val: () => value };
      },
      async remove() { remove(path); },
      async transaction(update) {
        await beforeTransaction(path);
        const current = read(path);
        const next = update(current);
        if (next === undefined) return { committed: false, snapshot: { val: () => current } };
        if (next === null) remove(path);
        else {
          const segments = path.split("/").filter(Boolean);
          const leaf = segments.pop();
          const parent = segments.reduce((value, key) => value?.[key], data);
          if (parent && leaf) parent[leaf] = structuredClone(next);
        }
        return { committed: true, snapshot: { val: () => next } };
      },
    };
    return query;
  };
  return { data, ref };
};

test("stale realtime cleanup uses server timestamps and removes bounded instance and readiness rows", async () => {
  const churchId = "church-cleanup";
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const rtdb = makeRealtimeDatabase({
    churches: {
      [churchId]: {
        data: {
          activeInstances: {
            stale: { serverLastActiveAt: now - 4_000_000, lastActive: new Date(now).toISOString() },
            current: { serverLastActiveAt: now - 1_000, lastActive: new Date(now - 10_000_000).toISOString() },
            clientOnly: { lastActive: new Date(now - 10_000_000).toISOString() },
          },
          presentation: {
            mediaPreparationReadiness: {
              projector: {
                "display-1": {
                  oldSession: { serverReportedAt: now - 4_000_000, reportedAt: now },
                  liveSession: { serverReportedAt: now - 1_000, reportedAt: now - 4_000_000 },
                  legacySession: { reportedAt: now - 4_000_000 },
                },
              },
            },
          },
        },
      },
    },
  });
  const firestore = {
    collection(name) {
      assert.equal(name, "churches");
      const query = {
        orderBy() { return query; },
        startAfter() { return query; },
        limit() { return query; },
        async get() { return { empty: false, docs: [{ id: churchId }] }; },
      };
      return query;
    },
  };
  const cleanup = createRealtimeStaleDataCleanup({
    getFirestore: () => firestore,
    getRealtimeDatabase: () => rtdb,
    now: () => now,
    staleAfterMs: 60_000,
    maxPerQuery: 1,
  });

  const metrics = await cleanup.runOnce();
  assert.deepEqual(metrics, {
    churchesScanned: 1,
    activeInstancesRemoved: 1,
    readinessReportsRemoved: 1,
  });
  assert.equal(rtdb.data.churches[churchId].data.activeInstances.stale, undefined);
  assert.ok(rtdb.data.churches[churchId].data.activeInstances.current);
  assert.ok(rtdb.data.churches[churchId].data.activeInstances.clientOnly);
  const readiness = rtdb.data.churches[churchId].data.presentation.mediaPreparationReadiness.projector["display-1"];
  assert.equal(readiness.oldSession, undefined);
  assert.ok(readiness.liveSession);
  assert.ok(readiness.legacySession);
});

test("readiness cleanup cursors through output and device pages larger than twenty", async () => {
  const churchId = "church-cleanup-pages";
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const readiness = {};
  for (let output = 0; output < 22; output += 1) {
    const devices = {};
    const deviceCount = output === 0 ? 22 : 1;
    for (let device = 0; device < deviceCount; device += 1) {
      devices[`device-${String(device).padStart(2, "0")}`] = {
        [`session-${output}-${device}`]: { serverReportedAt: now - 120_000 },
      };
    }
    readiness[`output-${String(output).padStart(2, "0")}`] = devices;
  }
  const rtdb = makeRealtimeDatabase({
    churches: { [churchId]: { data: { presentationReadiness: readiness } } },
  });
  const firestore = {
    collection() {
      const query = {
        orderBy() { return query; },
        startAfter() { return query; },
        limit() { return query; },
        async get() { return { empty: false, docs: [{ id: churchId }] }; },
      };
      return query;
    },
  };
  const cleanup = createRealtimeStaleDataCleanup({
    getFirestore: () => firestore,
    getRealtimeDatabase: () => rtdb,
    now: () => now,
    staleAfterMs: 60_000,
    maxPerQuery: 100,
  });

  const first = await cleanup.runOnce();
  const second = await cleanup.runOnce();
  const third = await cleanup.runOnce();
  assert.equal(first.readinessReportsRemoved, 39);
  assert.equal(second.readinessReportsRemoved, 2);
  assert.equal(third.readinessReportsRemoved, 2);
  for (const output of Object.values(rtdb.data.churches[churchId].data.presentationReadiness)) {
    for (const device of Object.values(output)) assert.deepEqual(device, {});
  }
});

test("stale cleanup leaves a newer replacement record in place", async () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  let updated = false;
  const rtdb = makeRealtimeDatabase({
    churches: {
      "church-cleanup-race": {
        data: { activeInstances: { runtime: { hostId: "runtime", serverLastActiveAt: now - 120_000 } } },
      },
    },
  }, {
    beforeTransaction: async (path) => {
      if (path.endsWith("/activeInstances/runtime") && !updated) {
        updated = true;
        const record = rtdb.data.churches["church-cleanup-race"].data.activeInstances.runtime;
        record.serverLastActiveAt = now;
      }
    },
  });
  const firestore = {
    collection() {
      const query = {
        orderBy() { return query; },
        startAfter() { return query; },
        limit() { return query; },
        async get() { return { empty: false, docs: [{ id: "church-cleanup-race" }] }; },
      };
      return query;
    },
  };
  const cleanup = createRealtimeStaleDataCleanup({
    getFirestore: () => firestore,
    getRealtimeDatabase: () => rtdb,
    now: () => now,
    staleAfterMs: 60_000,
  });

  const metrics = await cleanup.runOnce();
  assert.equal(metrics.activeInstancesRemoved, 0);
  assert.equal(rtdb.data.churches["church-cleanup-race"].data.activeInstances.runtime.serverLastActiveAt, now);
});
