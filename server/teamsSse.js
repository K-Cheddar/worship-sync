import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";

// The document is an invalidation checkpoint only. It contains monotonic
// counters, not event payloads, schedule IDs, plan IDs, or member information.
const TEAMS_STREAM_COLLECTION = "teamsStreamInvalidations";
const FAMILY_FIELDS = {
  teams: "teamsRevision",
  "service-plans": "servicePlansRevision",
  templates: "templatesRevision",
};
const REVISION_FAMILIES = Object.keys(FAMILY_FIELDS);
const hashChurchId = (churchId) =>
  createHash("sha256").update(String(churchId)).digest("hex");
const defaultErrorReporter = (message, error) => console.error(message, error);

const parseRevisionDocument = (snapshot) => {
  const data = snapshot?.exists ? snapshot.data() : null;
  const revisions = {};
  const trusted = !data || REVISION_FAMILIES.every((family) => {
    const value = data[FAMILY_FIELDS[family]];
    return value === undefined || (Number.isSafeInteger(value) && value >= 0);
  });
  for (const family of REVISION_FAMILIES) {
    const value = Number(data?.[FAMILY_FIELDS[family]]);
    revisions[family] = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
  return {
    revisions,
    trusted,
    epoch: typeof data?.epoch === "string" ? data.epoch : null,
    teamsInstanceId: typeof data?.teamsInstanceId === "string" ? data.teamsInstanceId : null,
  };
};

const changedFamilies = (previous, next) => REVISION_FAMILIES.filter(
  (family) => previous.revisions[family] !== next.revisions[family],
);

const scopeForEvent = (type) => {
  if (String(type || "").startsWith("service-plan-template-")) return "templates";
  if (String(type || "").startsWith("service-plan-")) return "service-plans";
  return "teams";
};

/** A transport factory lets emulator tests run two independent server instances. */
export const createTeamsSseTransport = ({
  getFirestore = () => null,
  onError = defaultErrorReporter,
  coalesceMs = 100,
  retryBaseMs = 500,
  retryMaxMs = 30_000,
  increment = FieldValue.increment,
  serverTimestamp = FieldValue.serverTimestamp,
  onFirestoreWrite,
} = {}) => {
  const instanceId = randomUUID();
  const clientsByChurch = new Map();
  const firestoreListeners = new Map();
  const observedRevisions = new Map();
  const pendingWrites = new Map();
  const timeZoneClients = new Map();

  const log = (message, error) => {
    try { onError(message, error); } catch { /* logging must not break delivery */ }
  };

  const currentCoalesceMs = () => {
    const value = typeof coalesceMs === "function" ? coalesceMs() : coalesceMs;
    return Number.isFinite(value) && value >= 0 ? value : 100;
  };

  const emitTo = (churchId, streamKind, event) => {
    const clients = clientsByChurch.get(churchId);
    if (!clients) return;
    for (const client of clients) {
      if (client.streamKind === streamKind && !client.isClosed?.()) {
        Promise.resolve(client.deliverProtectedEvent(event)).catch((error) => {
          log(`${streamKind} SSE event delivery failed.`, error);
          client.close?.();
        });
      }
    }
  };

  const emitRevisionSnapshot = (churchId, client, state, initial = false) => {
    Promise.resolve(client.deliverProtectedEvent({
      type: "stream-revisions",
      revisions: state.revisions,
      trusted: state.trusted,
      initial,
    })).catch((error) => {
      log("Could not deliver SSE revision checkpoint.", error);
      client.close?.();
    });
  };

  const deliverFamilyChange = (churchId, family, revision) => {
    if (family === "teams") {
      emitTo(churchId, "teams", {
        type: "teams-data-changed",
        scope: "teams",
        revision,
      });
    } else if (family === "service-plans") {
      emitTo(churchId, "services", {
        type: "service-plans-invalidated",
        revision,
      });
    } else if (family === "templates") {
      emitTo(churchId, "services", { type: "service-plan-templates-invalidated", revision });
    }
  };

  const stopFirestoreListenerIfUnused = (churchId) => {
    if (clientsByChurch.has(churchId)) return;
    const listener = firestoreListeners.get(churchId);
    if (!listener) return;
    firestoreListeners.delete(churchId);
    clearTimeout(listener.retryTimer);
    try { listener.unsubscribe?.(); } catch { /* already closed */ }
    observedRevisions.delete(churchId);
  };

  const handleSnapshot = (churchId, listener, snapshot) => {
    const next = parseRevisionDocument(snapshot);
    const previous = observedRevisions.get(churchId);
    observedRevisions.set(churchId, next);
    listener.retryCount = 0;

    if (!previous) {
      const clients = clientsByChurch.get(churchId);
      for (const client of clients || []) emitRevisionSnapshot(churchId, client, next, true);
      return;
    }

    const changes = changedFamilies(previous, next);
    const reset = !next.trusted || REVISION_FAMILIES.some(
      (family) => next.revisions[family] < previous.revisions[family],
    ) || (previous.epoch && next.epoch && previous.epoch !== next.epoch && changes.length === 0);
    if (reset) {
      emitTo(churchId, "teams", { type: "teams-data-changed", scope: "all" });
      emitTo(churchId, "services", { type: "service-plans-invalidated" });
      const clients = clientsByChurch.get(churchId);
      for (const client of clients || []) emitRevisionSnapshot(churchId, client, next, false);
      return;
    }

    for (const family of changes) {
      // The originating instance already delivered its local invalidation.
      // Suppress only a single known local revision; a multi-revision jump can
      // include remote work and must still reconcile through the broad path.
      if (
        family === "teams" &&
        next.teamsInstanceId === instanceId &&
        next.revisions.teams - previous.revisions.teams === 1
      ) continue;
      deliverFamilyChange(churchId, family, next.revisions[family]);
    }
  };

  const scheduleListenerRetry = (churchId, listener) => {
    if (listener.retryTimer || !clientsByChurch.has(churchId)) return;
    const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(listener.retryCount, 8));
    listener.retryCount += 1;
    listener.retryTimer = setTimeout(() => {
      listener.retryTimer = null;
      startFirestoreListener(churchId, listener);
    }, delay);
  };

  const startFirestoreListener = (churchId, existingListener = null) => {
    const database = getFirestore?.();
    if (!database || !clientsByChurch.has(churchId)) return;
    const listener = existingListener || firestoreListeners.get(churchId) || {
      unsubscribe: null,
      retryTimer: null,
      retryCount: 0,
      active: false,
    };
    if (listener.active || listener.retryTimer) return;
    firestoreListeners.set(churchId, listener);
    listener.active = true;
    try {
      const reference = database
        .collection(TEAMS_STREAM_COLLECTION)
        .doc(hashChurchId(churchId));
      listener.unsubscribe = reference.onSnapshot(
        (snapshot) => {
          if (firestoreListeners.get(churchId) === listener) handleSnapshot(churchId, listener, snapshot);
        },
        (error) => {
          if (firestoreListeners.get(churchId) !== listener) return;
          log("Teams/Services SSE Firestore listener failed; retrying.", error);
          listener.active = false;
          try { listener.unsubscribe?.(); } catch { /* listener already stopped */ }
          listener.unsubscribe = null;
          scheduleListenerRetry(churchId, listener);
        },
      );
    } catch (error) {
      listener.active = false;
      log("Could not start the Teams/Services SSE Firestore listener.", error);
      scheduleListenerRetry(churchId, listener);
    }
  };

  const publishInvalidation = async (churchId, families) => {
    const database = getFirestore?.();
    if (!database) return;
    const reference = database
      .collection(TEAMS_STREAM_COLLECTION)
      .doc(hashChurchId(churchId));
    const write = {
      churchId,
      epoch: randomUUID(),
      updatedAt: serverTimestamp(),
    };
    for (const family of families) {
      write[FAMILY_FIELDS[family]] = increment(1);
    }
    if (families.includes("teams")) write.teamsInstanceId = instanceId;
    await reference.set(write, { merge: true });
    onFirestoreWrite?.({ churchId, families: [...families] });
  };

  const schedulePendingWrite = (churchId, pending, delay) => {
    if (pending.timer || pending.writing || pending.families.size === 0) return;
    pending.timer = setTimeout(() => {
      pending.timer = null;
      void flushPendingWrite(churchId, pending);
    }, delay);
  };

  const flushPendingWrite = async (churchId, pending) => {
    if (pending.writing || pending.families.size === 0) return;
    pending.writing = true;
    const families = [...pending.families];
    pending.families.clear();
    try {
      await publishInvalidation(churchId, families);
      pending.retryCount = 0;
    } catch (error) {
      log("Could not publish cross-instance Teams/Services invalidation.", error);
      families.forEach((family) => pending.families.add(family));
      pending.retryCount += 1;
    } finally {
      pending.writing = false;
      if (pending.families.size > 0) {
        const delay = pending.retryCount > 0
          ? Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(pending.retryCount, 8))
          : currentCoalesceMs();
        schedulePendingWrite(churchId, pending, delay);
      } else if (pendingWrites.get(churchId) === pending) {
        pendingWrites.delete(churchId);
      }
    }
  };

  const queueInvalidation = (churchId, family) => {
    if (!getFirestore?.() || !FAMILY_FIELDS[family]) return;
    let pending = pendingWrites.get(churchId);
    if (!pending) {
      pending = { families: new Set(), timer: null, writing: false, retryCount: 0 };
      pendingWrites.set(churchId, pending);
    }
    pending.families.add(family);
    schedulePendingWrite(churchId, pending, currentCoalesceMs());
  };

  const registerSubscriber = (churchId, client, streamKind) => {
    if (!churchId || !client) return null;
    const subscriber = client.deliverProtectedEvent
      ? client
      : createLegacySubscriber(churchId, client, streamKind);
    subscriber.streamKind = streamKind;
    const clients = clientsByChurch.get(churchId) || new Set();
    if (clients.has(subscriber)) return subscriber;
    clients.add(subscriber);
    clientsByChurch.set(churchId, clients);
    startFirestoreListener(churchId);
    const current = observedRevisions.get(churchId);
    if (current) emitRevisionSnapshot(churchId, subscriber, current, false);
    return subscriber;
  };

  const createLegacySubscriber = (churchId, response, streamKind, authorize) => {
    let closed = false;
    const write = (event) => {
      if (closed || response.writableEnded || response.destroyed) return false;
      try { return response.write(`data: ${JSON.stringify(event)}\n\n`); } catch (error) {
        log(`${streamKind} SSE response write failed.`, error);
        return false;
      }
    };
    const subscriber = {
      res: response,
      streamKind,
      isClosed: () => closed || response.writableEnded || response.destroyed,
      async deliverProtectedEvent(event) {
        if (subscriber.isClosed()) return;
        let authorization = true;
        try { authorization = await (authorize ? authorize() : true); } catch (error) {
          log(`${streamKind} SSE authorization failed.`, error);
          closed = true;
          response.end?.();
          detachSubscriber(churchId, subscriber);
          return;
        }
        const allowed = authorization === true || authorization?.status === "allow";
        if (!allowed) {
          if (authorization === false || authorization?.status === "deny") {
            write({ type: "access-revoked" });
          }
          closed = true;
          response.end?.();
          detachSubscriber(churchId, subscriber);
          return;
        }
        write(event);
      },
      revoke() {
        if (closed) return;
        write({ type: "access-revoked" });
        closed = true;
        response.end?.();
        detachSubscriber(churchId, subscriber);
      },
      close() { closed = true; },
    };
    return subscriber;
  };

  const detachSubscriber = (churchId, subscriberOrResponse) => {
    const clients = clientsByChurch.get(churchId);
    if (!clients) return;
    for (const client of clients) {
      if (client === subscriberOrResponse || client.res === subscriberOrResponse) clients.delete(client);
    }
    if (clients.size === 0) clientsByChurch.delete(churchId);
    stopFirestoreListenerIfUnused(churchId);
  };

  const addTeamsSseClient = (churchId, client, { authorize } = {}) => {
    const subscriber = client.deliverProtectedEvent
      ? client
      : createLegacySubscriber(churchId, client, "teams", authorize);
    registerSubscriber(churchId, subscriber, "teams");
  };

  const removeTeamsSseClient = (churchId, client) => detachSubscriber(churchId, client);
  const addServicePlanSseClient = (churchId, client) => registerSubscriber(churchId, client, "services");
  const removeServicePlanSseClient = (churchId, client) => detachSubscriber(churchId, client);

  const emitTeamsEvent = (churchId, type, payload = {}) => {
    if (!churchId) return;
    const scope = scopeForEvent(type);
    if (scope === "teams") {
      const scheduleId = type === "schedule-updated" &&
        typeof payload?.schedule?.scheduleId === "string"
        ? payload.schedule.scheduleId.trim()
        : "";
      emitTo(churchId, "teams", {
        type: "teams-data-changed",
        scope,
        ...(scheduleId ? { scheduleIds: [scheduleId] } : {}),
      });
    } else if (scope === "service-plans") {
      emitTo(churchId, "services", { type: "service-plans-invalidated" });
    } else {
      emitTo(churchId, "services", { type: "service-plan-templates-invalidated" });
    }
    queueInvalidation(churchId, scope);
  };

  const emitServicePlanEvent = (churchId, type, payload = {}) => {
    if (
      !churchId ||
      (type !== "service-plan-updated" && type !== "service-plan-removed") ||
      typeof payload.planKey !== "string" ||
      !payload.planKey.trim()
    ) return;
    emitTeamsEvent(churchId, type);
  };

  const addTimeZoneClient = (churchId, client) => {
    const clients = timeZoneClients.get(churchId) || new Set();
    clients.add(client);
    timeZoneClients.set(churchId, clients);
  };

  const removeTimeZoneClient = (churchId, client) => {
    const clients = timeZoneClients.get(churchId);
    if (!clients) return;
    clients.delete(client);
    if (clients.size === 0) timeZoneClients.delete(churchId);
  };

  const emitChurchServiceTimeZoneInvalidation = (churchId, revision) => {
    const clients = timeZoneClients.get(churchId);
    if (!clients?.size || typeof revision !== "string") return;
    const event = `data: ${JSON.stringify({
      type: "service-time-zone-revision",
      churchId,
      serviceTimeZoneRevision: revision,
    })}\n\n`;
    for (const client of clients) {
      try { client.write(event); } catch (error) {
        log("Could not write church service timezone SSE event.", error);
      }
    }
  };

  return {
    addTeamsSseClient,
    removeTeamsSseClient,
    addServicePlanSseClient,
    removeServicePlanSseClient,
    addChurchServiceTimeZoneSseClient: addTimeZoneClient,
    removeChurchServiceTimeZoneSseClient: removeTimeZoneClient,
    emitChurchServiceTimeZoneInvalidation,
    emitTeamsEvent,
    emitServicePlanEvent,
    getActiveListenerCount: () => [...firestoreListeners.values()].filter((listener) => listener.active).length,
    getPendingWriteCount: () => pendingWrites.size,
  };
};

const defaultConfig = { getFirestore: null, onError: defaultErrorReporter, coalesceMs: 100 };
const defaultTransport = createTeamsSseTransport({
  getFirestore: () => defaultConfig.getFirestore?.(),
  onError: (message, error) => defaultConfig.onError(message, error),
  coalesceMs: () => defaultConfig.coalesceMs,
});

export const configureTeamsSseTransport = ({ getFirestore, onError, coalesceMs = 100 } = {}) => {
  defaultConfig.getFirestore = typeof getFirestore === "function" ? getFirestore : null;
  defaultConfig.onError = typeof onError === "function" ? onError : defaultErrorReporter;
  defaultConfig.coalesceMs = Number.isFinite(coalesceMs) && coalesceMs >= 0 ? coalesceMs : 100;
};

export const addTeamsSseClient = (...args) => defaultTransport.addTeamsSseClient(...args);
export const removeTeamsSseClient = (...args) => defaultTransport.removeTeamsSseClient(...args);
export const addServicePlanSseClient = (...args) => defaultTransport.addServicePlanSseClient(...args);
export const removeServicePlanSseClient = (...args) => defaultTransport.removeServicePlanSseClient(...args);
export const addChurchServiceTimeZoneSseClient = (...args) => defaultTransport.addChurchServiceTimeZoneSseClient(...args);
export const removeChurchServiceTimeZoneSseClient = (...args) => defaultTransport.removeChurchServiceTimeZoneSseClient(...args);
export const emitChurchServiceTimeZoneInvalidation = (...args) => defaultTransport.emitChurchServiceTimeZoneInvalidation(...args);
export const emitTeamsEvent = (...args) => defaultTransport.emitTeamsEvent(...args);
export const emitServicePlanEvent = (...args) => defaultTransport.emitServicePlanEvent(...args);
