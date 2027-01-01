import { HOME_SHORTCUT_MAX_LIMIT, PRIMARY_NAVIGATION_MAX_CUSTOM_LIMIT } from "./homeShortcutCatalog";

const STORAGE_VERSION = 2;
const LEGACY_STORAGE_VERSION = 1;
const STORAGE_PREFIX = "worshipsync.home-shortcuts.v1:";
const FEATURE_HINT_STORAGE_PREFIX = "worshipsync.feature-hints.v1:";
const SAFE_SHORTCUT_ID = /^[A-Za-z0-9:_-]{1,150}$/;
const SAFE_FEATURE_HINT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9]\d*$/;
export const HOME_PREFERENCES_CHANGED_EVENT = "worshipsync-home-preferences-changed";

export type HomeShortcutPreferenceIdentity = {
  loginState?: string | null;
  sessionKind?: string | null;
  churchId?: string | null;
  userId?: string | null;
  hostId?: string | null;
};

export type HomeShortcutPreference = {
  initialized: boolean;
  selectedIds: string[];
};

type StoredHomeShortcutPreference = {
  version: number;
  selectedIds: unknown;
  navigationIds?: unknown;
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const getStorage = (storage?: StorageLike): StorageLike | null => {
  if (storage) return storage;
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

const getPreferenceOwner = (identity: HomeShortcutPreferenceIdentity) => {
  const churchId = identity.churchId?.trim() || (identity.loginState === "guest" ? "demo" : "");
  if (!churchId) return null;

  if (identity.loginState === "guest") {
    return { churchId, owner: "guest:demo" };
  }
  if (identity.loginState !== "success") return null;

  if (identity.sessionKind === "workstation" && identity.hostId?.trim()) {
    return { churchId, owner: `workstation:${identity.hostId.trim()}` };
  }
  if (identity.sessionKind === "human" && identity.userId?.trim()) {
    return { churchId, owner: `account:${identity.userId.trim()}` };
  }
  return null;
};

export const getHomeShortcutPreferenceKey = (
  identity: HomeShortcutPreferenceIdentity,
): string | null => {
  const owner = getPreferenceOwner(identity);
  if (!owner) return null;
  try {
    return `${STORAGE_PREFIX}${encodeURIComponent(JSON.stringify([owner.churchId, owner.owner]))}`;
  } catch {
    return null;
  }
};

const getHomeFeatureHintPreferenceKey = (
  identity: HomeShortcutPreferenceIdentity,
  featureId: string,
): string | null => {
  if (!SAFE_FEATURE_HINT_ID.test(featureId)) return null;
  const owner = getPreferenceOwner(identity);
  if (!owner) return null;
  const scope = owner.owner.startsWith("account:")
    ? owner.owner
    : JSON.stringify([owner.churchId, owner.owner]);
  try {
    return `${FEATURE_HINT_STORAGE_PREFIX}${encodeURIComponent(JSON.stringify([scope, featureId]))}`;
  } catch {
    return null;
  }
};

export const hasAcknowledgedHomeFeatureHint = (
  identity: HomeShortcutPreferenceIdentity,
  featureId: string,
  storage?: StorageLike,
): boolean => {
  const availableStorage = getStorage(storage);
  const key = getHomeFeatureHintPreferenceKey(identity, featureId);
  if (!availableStorage || !key) return false;
  try {
    return availableStorage.getItem(key) === "acknowledged";
  } catch {
    return false;
  }
};

export const acknowledgeHomeFeatureHint = (
  identity: HomeShortcutPreferenceIdentity,
  featureId: string,
  storage?: StorageLike,
): boolean => {
  const availableStorage = getStorage(storage);
  const key = getHomeFeatureHintPreferenceKey(identity, featureId);
  if (!availableStorage || !key) return false;
  try {
    availableStorage.setItem(key, "acknowledged");
    return true;
  } catch {
    return false;
  }
};

const normalizeSelectedIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  value.forEach((candidate) => {
    if (typeof candidate !== "string") return;
    const id = candidate.trim();
    if (!SAFE_SHORTCUT_ID.test(id) || seen.has(id) || ids.length >= HOME_SHORTCUT_MAX_LIMIT) return;
    seen.add(id);
    ids.push(id);
  });
  return ids;
};

const normalizeNavigationIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  value.forEach((candidate) => {
    if (typeof candidate !== "string") return;
    const id = candidate.trim();
    if (!SAFE_SHORTCUT_ID.test(id) || seen.has(id) || ids.length >= PRIMARY_NAVIGATION_MAX_CUSTOM_LIMIT) return;
    seen.add(id);
    ids.push(id);
  });
  return ids;
};

const readStoredRecord = (identity: HomeShortcutPreferenceIdentity, storage?: StorageLike) => {
  const availableStorage = getStorage(storage);
  const key = getHomeShortcutPreferenceKey(identity);
  if (!availableStorage || !key) return { availableStorage: null, key: null, record: null };
  try {
    const serialized = availableStorage.getItem(key);
    if (!serialized) return { availableStorage, key, record: null };
    const record = JSON.parse(serialized) as Partial<StoredHomeShortcutPreference>;
    if ((record.version !== STORAGE_VERSION && record.version !== LEGACY_STORAGE_VERSION) || !Array.isArray(record.selectedIds)) {
      return { availableStorage, key, record: null };
    }
    return { availableStorage, key, record };
  } catch {
    return { availableStorage, key, record: null };
  }
};

export const readHomeShortcutPreference = (
  identity: HomeShortcutPreferenceIdentity,
  storage?: StorageLike,
): HomeShortcutPreference => {
  const { record } = readStoredRecord(identity, storage);
  if (!record) return { initialized: false, selectedIds: [] };
  return {
    initialized: true,
    selectedIds: normalizeSelectedIds(record.selectedIds),
  };
};

export const readHomeNavigationPreference = (
  identity: HomeShortcutPreferenceIdentity,
  storage?: StorageLike,
): HomeShortcutPreference => {
  const { record } = readStoredRecord(identity, storage);
  if (!record || !Array.isArray(record.navigationIds)) return { initialized: false, selectedIds: [] };
  return { initialized: true, selectedIds: normalizeNavigationIds(record.navigationIds) };
};

const writePreferenceField = (
  identity: HomeShortcutPreferenceIdentity,
  field: "selectedIds" | "navigationIds",
  selectedIds: string[],
  storage?: StorageLike,
): boolean => {
  const { availableStorage, key, record } = readStoredRecord(identity, storage);
  if (!availableStorage || !key) return false;
  try {
    const nextRecord = {
      version: STORAGE_VERSION,
      selectedIds: normalizeSelectedIds(record?.selectedIds),
      ...(Array.isArray(record?.navigationIds) ? { navigationIds: normalizeNavigationIds(record.navigationIds) } : {}),
      [field]: field === "navigationIds" ? normalizeNavigationIds(selectedIds) : normalizeSelectedIds(selectedIds),
    };
    availableStorage.setItem(key, JSON.stringify(nextRecord));
    return true;
  } catch {
    return false;
  }
};

export const writeHomeShortcutPreference = (
  identity: HomeShortcutPreferenceIdentity,
  selectedIds: string[],
  storage?: StorageLike,
): boolean => writePreferenceField(identity, "selectedIds", selectedIds, storage);

export const writeHomeNavigationPreference = (
  identity: HomeShortcutPreferenceIdentity,
  selectedIds: string[],
  storage?: StorageLike,
): boolean => writePreferenceField(identity, "navigationIds", selectedIds, storage);

export const writeHomePreferences = (
  identity: HomeShortcutPreferenceIdentity,
  shortcutIds: string[],
  navigationIds: string[],
  storage?: StorageLike,
): boolean => {
  const { availableStorage, key } = readStoredRecord(identity, storage);
  if (!availableStorage || !key) return false;
  try {
    availableStorage.setItem(key, JSON.stringify({
      version: STORAGE_VERSION,
      selectedIds: normalizeSelectedIds(shortcutIds),
      navigationIds: normalizeNavigationIds(navigationIds),
    }));
    return true;
  } catch {
    return false;
  }
};
