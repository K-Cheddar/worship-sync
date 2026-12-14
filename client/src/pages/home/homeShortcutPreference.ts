import { HOME_SHORTCUT_MAX_LIMIT } from "./homeShortcutCatalog";

const STORAGE_VERSION = 1;
const STORAGE_PREFIX = "worshipsync.home-shortcuts.v1:";
const SAFE_SHORTCUT_ID = /^[A-Za-z0-9:_-]{1,150}$/;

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

export const readHomeShortcutPreference = (
  identity: HomeShortcutPreferenceIdentity,
  storage?: StorageLike,
): HomeShortcutPreference => {
  const availableStorage = getStorage(storage);
  const key = getHomeShortcutPreferenceKey(identity);
  if (!availableStorage || !key) return { initialized: false, selectedIds: [] };
  try {
    const serialized = availableStorage.getItem(key);
    if (!serialized) return { initialized: false, selectedIds: [] };
    const record = JSON.parse(serialized) as Partial<StoredHomeShortcutPreference>;
    if (record.version !== STORAGE_VERSION || !Array.isArray(record.selectedIds)) {
      return { initialized: false, selectedIds: [] };
    }
    return {
      initialized: true,
      selectedIds: normalizeSelectedIds(record.selectedIds),
    };
  } catch {
    return { initialized: false, selectedIds: [] };
  }
};

export const writeHomeShortcutPreference = (
  identity: HomeShortcutPreferenceIdentity,
  selectedIds: string[],
  storage?: StorageLike,
): boolean => {
  const availableStorage = getStorage(storage);
  const key = getHomeShortcutPreferenceKey(identity);
  if (!availableStorage || !key) return false;
  try {
    availableStorage.setItem(key, JSON.stringify({
      version: STORAGE_VERSION,
      selectedIds: normalizeSelectedIds(selectedIds),
    }));
    return true;
  } catch {
    return false;
  }
};
