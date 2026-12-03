import { createHash, randomUUID } from "node:crypto";

// Teams data remains in Firestore. A single revision document per church lets
// server instances forward only an opaque invalidation; it carries no schedule,
// roster, service-plan, or assignment data.
const TEAMS_STREAM_COLLECTION = "teamsStreamInvalidations";
const instanceId = randomUUID();
const teamsSseClients = new Map();
const teamsSseFirestoreListeners = new Map();
const pendingFirestoreInvalidations = new Map();
const servicePlanSseClients = new Map();
const churchServiceTimeZoneSseClients = new Map();
let getFirestoreForTeamsSse = null;
const defaultTeamsSseErrorReporter = (message, error) => console.error(message, error);
let reportTeamsSseError = defaultTeamsSseErrorReporter;
let invalidationCoalesceMs = 100;

export const configureTeamsSseTransport = ({
  getFirestore,
  onError,
  coalesceMs = 100,
} = {}) => {
  getFirestoreForTeamsSse = typeof getFirestore === "function" ? getFirestore : null;
  reportTeamsSseError = typeof onError === "function" ? onError : defaultTeamsSseErrorReporter;
  invalidationCoalesceMs = Number.isFinite(coalesceMs) && coalesceMs >= 0 ? coalesceMs : 100;
};

const getInvalidationDocId = (churchId) =>
  createHash("sha256").update(String(churchId)).digest("hex");

const getClients = (clientsByChurch, churchId) => clientsByChurch.get(churchId);

const addClient = (clientsByChurch, churchId, res) => {
  if (!churchId || !res) return;
  const clients = clientsByChurch.get(churchId);
  if (clients) {
    clients.add(res);
    return;
  }
  clientsByChurch.set(churchId, new Set([res]));
};

const removeClient = (clientsByChurch, churchId, res) => {
  const clients = clientsByChurch.get(churchId);
  if (!clients) return;
  clients.delete(res);
  if (clients.size === 0) clientsByChurch.delete(churchId);
};

const stopFirestoreListenerIfUnused = (churchId) => {
  if (teamsSseClients.has(churchId)) return;
  const listener = teamsSseFirestoreListeners.get(churchId);
  if (!listener) return;
  teamsSseFirestoreListeners.delete(churchId);
  listener.unsubscribe();
};

const startFirestoreListener = (churchId) => {
  if (!getFirestoreForTeamsSse || teamsSseFirestoreListeners.has(churchId)) return;
  try {
    const db = getFirestoreForTeamsSse();
    const reference = db
      .collection(TEAMS_STREAM_COLLECTION)
      .doc(getInvalidationDocId(churchId));
    let isInitialSnapshot = true;
    let lastRevision = null;
    const unsubscribe = reference.onSnapshot(
      (snapshot) => {
        const current = snapshot.exists ? snapshot.data() : null;
        if (isInitialSnapshot) {
          isInitialSnapshot = false;
          lastRevision = Number(current?.revision) || 0;
          return;
        }
        const revision = Number(current?.revision) || 0;
        if (
          revision === lastRevision ||
          current?.instanceId === instanceId
        ) return;
        lastRevision = revision;
        const scope = ["teams", "service-plans", "templates"].includes(current?.scope)
          ? current.scope
          : "all";
        emitTeamsInvalidationLocally(churchId, scope);
      },
      (error) => reportTeamsSseError("Teams SSE Firestore listener failed.", error),
    );
    teamsSseFirestoreListeners.set(churchId, { unsubscribe });
  } catch (error) {
    reportTeamsSseError("Could not start the Teams SSE Firestore listener.", error);
  }
};

const publishTeamsInvalidation = async (churchId, scope = "all") => {
  if (!getFirestoreForTeamsSse) return;
  const db = getFirestoreForTeamsSse();
  const reference = db
    .collection(TEAMS_STREAM_COLLECTION)
    .doc(getInvalidationDocId(churchId));
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(reference);
    const revision = (Number(snapshot.data()?.revision) || 0) + 1;
    transaction.set(reference, {
      churchId,
      revision,
      instanceId,
      scope,
      updatedAt: new Date().toISOString(),
    });
  });
};

const queueCrossInstanceInvalidation = (churchId, scope) => {
  if (!getFirestoreForTeamsSse) return;
  const pending = pendingFirestoreInvalidations.get(churchId);
  if (pending) {
    pending.scope = combineScopes(pending.scope, scope);
    return;
  }
  const record = { scope, timer: null };
  record.timer = setTimeout(() => {
    pendingFirestoreInvalidations.delete(churchId);
    void publishTeamsInvalidation(churchId, record.scope).catch((error) =>
      reportTeamsSseError("Could not publish cross-instance Teams invalidation.", error),
    );
  }, invalidationCoalesceMs);
  pendingFirestoreInvalidations.set(churchId, record);
};

const writeEvent = (client, event) => {
  if (client.destroyed || client.res.writableEnded || client.res.destroyed) return;
  try {
    client.res.write(`data: ${JSON.stringify(event)}\n\n`);
  } catch (error) {
    reportTeamsSseError("Could not write Teams SSE event.", error);
  }
};

const revokeClient = (client) => {
  if (client.destroyed) return;
  writeEvent(client, { type: "access-revoked" });
  client.destroyed = true;
  client.res.end();
};

const combineScopes = (first, next) => first === next ? first : "all";

const deliverTeamsInvalidation = async (client, scope = "all") => {
  if (client.destroyed || client.res.writableEnded || client.res.destroyed) return;
  if (client.authorizing) {
    client.pendingInvalidation = true;
    client.pendingScope = client.pendingScope
      ? combineScopes(client.pendingScope, scope)
      : scope;
    return;
  }
  client.authorizing = true;
  try {
    let authorized = false;
    try {
      authorized = await client.authorize();
    } catch (error) {
      reportTeamsSseError("Teams SSE subscriber authorization failed.", error);
    }
    if (!authorized) {
      revokeClient(client);
      return;
    }
    writeEvent(client, { type: "teams-data-changed", scope });
  } finally {
    client.authorizing = false;
    if (client.pendingInvalidation && !client.destroyed) {
      client.pendingInvalidation = false;
      const pendingScope = client.pendingScope || "all";
      client.pendingScope = null;
      void deliverTeamsInvalidation(client, pendingScope);
    }
  }
};

const emitTeamsInvalidationLocally = (churchId, scope = "all") => {
  const clients = getClients(teamsSseClients, churchId);
  if (!clients?.size) return;
  for (const client of clients) void deliverTeamsInvalidation(client, scope);
};

export const addTeamsSseClient = (churchId, res, { authorize } = {}) => {
  if (!churchId || !res || typeof authorize !== "function") return;
  const clients = teamsSseClients.get(churchId) || new Set();
  clients.add({
    res,
    authorize,
    authorizing: false,
    pendingInvalidation: false,
    pendingScope: null,
    destroyed: false,
  });
  teamsSseClients.set(churchId, clients);
  startFirestoreListener(churchId);
};

export const removeTeamsSseClient = (churchId, res) => {
  const clients = teamsSseClients.get(churchId);
  if (!clients) return;
  for (const client of clients) {
    if (client.res === res) {
      client.destroyed = true;
      clients.delete(client);
      break;
    }
  }
  if (clients.size === 0) {
    teamsSseClients.delete(churchId);
    stopFirestoreListenerIfUnused(churchId);
  }
};

export const addServicePlanSseClient = (churchId, res) => {
  addClient(servicePlanSseClients, churchId, res);
};

export const removeServicePlanSseClient = (churchId, res) => {
  removeClient(servicePlanSseClients, churchId, res);
};

export const addChurchServiceTimeZoneSseClient = (churchId, res) => {
  addClient(churchServiceTimeZoneSseClients, churchId, res);
};

export const removeChurchServiceTimeZoneSseClient = (churchId, res) => {
  removeClient(churchServiceTimeZoneSseClients, churchId, res);
};

export const emitChurchServiceTimeZoneInvalidation = (
  churchId,
  serviceTimeZoneRevision,
) => {
  const clients = churchServiceTimeZoneSseClients.get(churchId);
  if (!clients?.size || typeof serviceTimeZoneRevision !== "string") return;

  const event = JSON.stringify({
    type: "service-time-zone-revision",
    churchId,
    serviceTimeZoneRevision,
  });

  clients.forEach((client) => {
    try {
      client.write(`data: ${event}\n\n`);
    } catch (error) {
      reportTeamsSseError("Could not write church service timezone SSE event:", error);
    }
  });
};

/** Emits only a generic invalidation to Teams clients, never producer payloads. */
export const emitTeamsEvent = (churchId, type, _payload = {}) => {
  if (!churchId) return;
  const eventType = String(type || "");
  const scope = eventType.startsWith("service-plan-template-")
    ? "templates"
    : eventType.startsWith("service-plan-")
      ? "service-plans"
      : "teams";
  emitTeamsInvalidationLocally(churchId, scope);
  queueCrossInstanceInvalidation(churchId, scope);
};

/**
 * Services keeps its own plan-key channel. The Teams stream receives only a
 * generic invalidation so its subscriber must use its current authorized APIs.
 */
export const emitServicePlanEvent = (churchId, type, payload = {}) => {
  if (
    !churchId ||
    (type !== "service-plan-updated" && type !== "service-plan-removed") ||
    typeof payload.planKey !== "string" ||
    !payload.planKey.trim()
  ) return;

  emitTeamsEvent(churchId, type);

  const clients = servicePlanSseClients.get(churchId);
  if (!clients?.size) return;

  const event = JSON.stringify({
    type,
    planKey: payload.planKey,
  });

  clients.forEach((client) => {
    try {
      client.write(`data: ${event}\n\n`);
    } catch (error) {
      reportTeamsSseError("Could not write Services plan SSE event:", error);
    }
  });
};
