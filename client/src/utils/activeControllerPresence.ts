type PresenceInventory = {
  token: symbol;
  controllerHostIds: string[] | null;
  applicationHostIds: string[] | null;
  observedAt: number;
};

const inventories = new Map<string, PresenceInventory>();
const presenceListeners = new Set<() => void>();
const MAX_ACTIVE_INSTANCE_AGE_MS = 60 * 60 * 1000;
const MAX_PRESENCE_SNAPSHOT_AGE_MS = 40 * 60 * 1000;

const notifyPresenceChanged = () => {
  presenceListeners.forEach((listener) => listener());
};

/** Wake presence subscribers when RTDB connectivity changes outside activeInstances. */
export const notifyActiveControllerPresenceChanged = () => {
  notifyPresenceChanged();
};

export const subscribeToActiveControllerPresence = (listener: () => void) => {
  presenceListeners.add(listener);
  return () => presenceListeners.delete(listener);
};

export const getControllerPresenceScope = (churchId: string, database: string) =>
  JSON.stringify([churchId, database.toLowerCase()]);

/**
 * Begin tracking the RTDB activeInstances snapshot for one shared content DB.
 * Until a complete snapshot arrives, cleanup must treat controller presence as
 * unknown. The returned handle prevents stale effects from replacing a newer
 * scope's inventory.
 */
export const beginActiveControllerPresence = (scope: string) => {
  const token = Symbol(scope);
  inventories.set(scope, {
    token,
    controllerHostIds: null,
    applicationHostIds: null,
    observedAt: 0,
  });
  notifyPresenceChanged();

  return {
    publish: (
      controllerHostIds: string[] | null,
      applicationHostIds: string[] | null = controllerHostIds,
    ) => {
      if (inventories.get(scope)?.token !== token) return;
      inventories.set(scope, {
        token,
        controllerHostIds,
        applicationHostIds,
        observedAt: Date.now(),
      });
      notifyPresenceChanged();
    },
    release: () => {
      if (inventories.get(scope)?.token === token) {
        inventories.delete(scope);
        notifyPresenceChanged();
      }
    },
  };
};

/** True only when a fresh RTDB snapshot shows no other app session for this tenant. */
export const isOnlyActiveContentDatabaseClient = (
  scope: string,
  hostId: string,
  now = Date.now(),
): boolean => {
  return getContentDatabaseClientPresence(scope, hostId, now) === "exclusive";
};

export const getContentDatabaseClientPresence = (
  scope: string,
  hostId: string,
  now = Date.now(),
): "unknown" | "exclusive" | "busy" => {
  const inventory = inventories.get(scope);
  const hostIds = inventory?.applicationHostIds;
  if (
    !inventory ||
    !hostIds ||
    !hostId ||
    now < inventory.observedAt ||
    now - inventory.observedAt > MAX_PRESENCE_SNAPSHOT_AGE_MS
  ) return "unknown";
  if (!hostIds.includes(hostId)) return "unknown";
  return hostIds.every((id) => id === hostId) ? "exclusive" : "busy";
};

export const waitForExclusiveContentDatabaseClient = (
  scope: string,
  hostId: string,
  timeoutMs = 10_000,
) => new Promise<boolean>((resolve) => {
  let finished = false;
  const finish = (exclusive: boolean) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    unsubscribe();
    resolve(exclusive);
  };
  const check = () => {
    const state = getContentDatabaseClientPresence(scope, hostId);
    if (state === "exclusive") finish(true);
  };
  const unsubscribe = subscribeToActiveControllerPresence(check);
  const timeout = setTimeout(() => finish(false), timeoutMs);
  check();
});

/** True only when a complete presence snapshot proves this is the sole Controller. */
export const isOnlyActiveController = (
  scope: string,
  hostId: string,
  now = Date.now(),
): boolean => {
  const inventory = inventories.get(scope);
  const hostIds = inventory?.controllerHostIds;
  if (
    !inventory ||
    !hostIds ||
    now < inventory.observedAt ||
    now - inventory.observedAt > MAX_PRESENCE_SNAPSHOT_AGE_MS ||
    hostIds.length !== 1 ||
    hostIds[0] !== hostId
  ) {
    return false;
  }
  return true;
};

export const isFreshActiveControllerRecord = (
  lastActive: string,
  now = Date.now(),
) => {
  const activeAt = Date.parse(lastActive);
  return Number.isFinite(activeAt) && now - activeAt <= MAX_ACTIVE_INSTANCE_AGE_MS;
};
