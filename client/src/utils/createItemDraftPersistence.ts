import {
  initialCreateItemState,
  type CreateItemState,
} from "../store/createItemSlice";

export type CreateItemDraftContext =
  | "song-library"
  | "controller"
  | "service-plan-song"
  | (string & {});

export type CreateItemDraftOwner = {
  churchId: string;
  accountId: string;
  databaseKey: string;
  context: CreateItemDraftContext;
  /** Previous physical PouchDB key, read only for safe recovery migration. */
  legacyDatabaseKey?: string;
};

export const resolveCreateItemDraftOwner = ({
  churchId,
  userId,
  hostId,
  sessionKind,
  loginState,
  databaseKey,
  physicalDatabaseKey,
  context,
}: {
  churchId?: string | null;
  userId?: string | null;
  hostId?: string | null;
  sessionKind?: string | null;
  loginState?: string | null;
  databaseKey?: string | null;
  physicalDatabaseKey?: string | null;
  context: CreateItemDraftContext;
}): CreateItemDraftOwner => {
  const isGuest = loginState === "guest";
  const logicalDatabaseKey = databaseKey?.trim().toLowerCase() || "";
  const legacyDatabaseKey = physicalDatabaseKey?.trim() || "";
  return {
    // Guest mode has no church or user ID. These reserved local-only scopes keep
    // its recovery records separate from every authenticated church/account.
    churchId: isGuest ? "guest:demo" : churchId || "",
    accountId: isGuest
      ? "guest:demo"
      : userId?.trim() || (hostId ? `${sessionKind || "session"}:${hostId}` : ""),
    // The account database is the stable content-session identity. The physical
    // PouchDB name is never allowed to become the owner when it initializes.
    databaseKey: logicalDatabaseKey,
    context,
    ...(legacyDatabaseKey && legacyDatabaseKey !== logicalDatabaseKey
      ? { legacyDatabaseKey }
      : {}),
  };
};

/** Compatibility alias for older callers; new code uses the canonical resolver. */
export const buildCreateItemDraftOwner = resolveCreateItemDraftOwner;

type PersistedCreateItemDraft = {
  version: 1;
  savedAt: number;
  draft: Omit<
    CreateItemState,
    "draftId" | "draftOwnerKey" | "lyricsImportCandidates" | "lyricsImportError"
  >;
};

const STORAGE_PREFIX = "worshipsync:create-item-draft:v1:";

const getStorage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const getCreateItemDraftStorageKey = (
  owner: CreateItemDraftOwner | null | undefined,
): string | null => {
  if (!owner?.churchId || !owner.accountId || !owner.databaseKey || !owner.context) return null;
  try {
    return `${STORAGE_PREFIX}${encodeURIComponent(JSON.stringify([
      owner.churchId,
      owner.accountId,
      owner.databaseKey,
      owner.context,
    ]))}`;
  } catch {
    return null;
  }
};

export const getCreateItemDraftStorageKeys = (
  owner: CreateItemDraftOwner | null | undefined,
): string[] => {
  if (!owner) return [];
  const canonical = getCreateItemDraftStorageKey(owner);
  if (!canonical) return [];
  const legacyOwner = owner.legacyDatabaseKey
    ? { ...owner, databaseKey: owner.legacyDatabaseKey, legacyDatabaseKey: undefined }
    : null;
  const legacy = legacyOwner ? getCreateItemDraftStorageKey(legacyOwner) : null;
  return [...new Set([canonical, legacy].filter((key): key is string => Boolean(key)))];
};

const metadataHasContent = (metadata: CreateItemState["songMetadata"]): boolean => {
  if (!metadata) return false;
  return Object.values(metadata).some((value) => {
    if (typeof value === "string") return Boolean(value.trim());
    if (typeof value === "number") return Number.isFinite(value) && value !== 0;
    if (typeof value === "boolean") return value;
    return value !== null && value !== undefined;
  });
};

/** True when the operator has entered content that would be costly to recreate. */
export const hasMeaningfulCreateItemDraft = (
  draft: CreateItemState | null | undefined,
): boolean => {
  if (!draft) return false;
  if (
    draft.name.trim() ||
    draft.text.trim() ||
    draft.songArtist.trim() ||
    draft.songAlbum.trim() ||
    metadataHasContent(draft.songMetadata)
  ) {
    return true;
  }

  return draft.type === "timer" && (
    draft.hours !== initialCreateItemState.hours ||
    draft.minutes !== initialCreateItemState.minutes ||
    draft.seconds !== initialCreateItemState.seconds ||
    draft.time !== initialCreateItemState.time ||
    draft.timerType !== initialCreateItemState.timerType
  );
};

const getPersistableDraft = (
  draft: CreateItemState,
): PersistedCreateItemDraft["draft"] => {
  const {
    draftId: _draftId,
    draftOwnerKey: _draftOwnerKey,
    lyricsImportCandidates: _lyricsImportCandidates,
    lyricsImportError: _lyricsImportError,
    ...persistedDraft
  } = draft;
  return persistedDraft;
};

const isValidDraft = (value: unknown): value is PersistedCreateItemDraft["draft"] => {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<CreateItemState>;
  return typeof draft.name === "string" &&
    typeof draft.text === "string" &&
    typeof draft.songArtist === "string" &&
    typeof draft.songAlbum === "string" &&
    (draft.type === "song" || draft.type === "free" || draft.type === "timer" || draft.type === "bible") &&
    typeof draft.hasUserSelectedType === "boolean" &&
    (draft.songMetadata === null || (typeof draft.songMetadata === "object" && !Array.isArray(draft.songMetadata))) &&
    typeof draft.hours === "number" && Number.isFinite(draft.hours) &&
    typeof draft.minutes === "number" && Number.isFinite(draft.minutes) &&
    typeof draft.seconds === "number" && Number.isFinite(draft.seconds) &&
    typeof draft.time === "string" &&
    (draft.songCreateId === undefined || draft.songCreateId === null || typeof draft.songCreateId === "string") &&
    (draft.timerType === "timer" || draft.timerType === "countdown");
};

const readDraftAtKey = (
  storage: Storage,
  key: string,
): { draft: CreateItemState | null; available: boolean } => {
  try {
    const raw = storage.getItem(key);
    if (!raw) return { draft: null, available: true };
    const value = JSON.parse(raw) as Partial<PersistedCreateItemDraft>;
    if (value.version !== 1 || !isValidDraft(value.draft)) return { draft: null, available: false };
    const draft: CreateItemState = {
      ...initialCreateItemState,
      ...value.draft,
      songCreateId: value.draft.songCreateId || null,
      draftId: 0,
      lyricsImportCandidates: [],
      lyricsImportError: "",
    };
    return { draft: hasMeaningfulCreateItemDraft(draft) ? draft : null, available: true };
  } catch {
    return { draft: null, available: false };
  }
};

export type CreateItemDraftRecovery = {
  draft: CreateItemState | null;
  canonicalDraft: CreateItemState | null;
  legacyDraft: CreateItemState | null;
  hasConflict: boolean;
  available: boolean;
};

/** Reads both the canonical logical-database key and its former physical key. */
export const readCreateItemDraftRecovery = (
  owner: CreateItemDraftOwner | null | undefined,
): CreateItemDraftRecovery => {
  const storage = getStorage();
  const keys = getCreateItemDraftStorageKeys(owner);
  if (!storage || !keys.length) {
    return { draft: null, canonicalDraft: null, legacyDraft: null, hasConflict: false, available: !keys.length };
  }
  const canonicalRead = readDraftAtKey(storage, keys[0]);
  const legacyRead = keys.length > 1 ? readDraftAtKey(storage, keys[1]) : { draft: null, available: true };
  const canonicalDraft = canonicalRead.draft;
  const legacyDraft = legacyRead.draft;
  const hasConflict = Boolean(
    canonicalDraft && legacyDraft && !createItemDraftsMatch(canonicalDraft, legacyDraft),
  );
  return {
    draft: canonicalDraft || legacyDraft,
    canonicalDraft,
    legacyDraft,
    hasConflict,
    available: canonicalRead.available && legacyRead.available,
  };
};

export type CreateItemDraftWriteResult =
  | { status: "saved"; draft: CreateItemState | null }
  | { status: "conflict"; draft: CreateItemState | null }
  | { status: "unavailable"; draft: null };

/**
 * Copies a legacy physical-name draft only when the logical key is empty, or
 * removes an identical duplicate. Different records are retained for an
 * explicit user choice.
 */
export const migrateCreateItemDraftToCanonical = (
  owner: CreateItemDraftOwner | null | undefined,
): CreateItemDraftWriteResult => {
  const recovery = readCreateItemDraftRecovery(owner);
  if (!recovery.available) return { status: "unavailable", draft: null };
  if (!owner?.legacyDatabaseKey || !recovery.legacyDraft) {
    return { status: "saved", draft: recovery.canonicalDraft };
  }
  if (recovery.hasConflict) {
    return { status: "conflict", draft: recovery.canonicalDraft };
  }
  const canonicalKey = getCreateItemDraftStorageKey(owner);
  const legacyKey = getCreateItemDraftStorageKeys(owner)[1];
  const storage = getStorage();
  if (!canonicalKey || !legacyKey || !storage) return { status: "unavailable", draft: null };

  if (!recovery.canonicalDraft) {
    const copied = saveCreateItemDraftIfUnchanged(owner, recovery.legacyDraft, null);
    if (copied.status !== "saved") return copied;
  }

  try {
    storage.removeItem(legacyKey);
    return { status: "saved", draft: recovery.legacyDraft };
  } catch {
    return { status: "unavailable", draft: null };
  }
};

/** Resolves two differing persisted candidates only after an explicit choice. */
export const resolveCreateItemDraftConflict = (
  owner: CreateItemDraftOwner | null | undefined,
  expected: Pick<CreateItemDraftRecovery, "canonicalDraft" | "legacyDraft">,
  keep: "canonical" | "legacy",
): CreateItemDraftWriteResult => {
  const keys = getCreateItemDraftStorageKeys(owner);
  const storage = getStorage();
  if (keys.length < 2 || !storage) return { status: "unavailable", draft: null };
  const current = readCreateItemDraftRecovery(owner);
  if (!current.available) return { status: "unavailable", draft: null };
  if (!current.hasConflict || !current.canonicalDraft || !current.legacyDraft ||
    !expected.canonicalDraft || !expected.legacyDraft ||
    !createItemDraftsMatch(current.canonicalDraft, expected.canonicalDraft) ||
    !createItemDraftsMatch(current.legacyDraft, expected.legacyDraft)) {
    return { status: "conflict", draft: current.canonicalDraft || current.legacyDraft };
  }
  const selectedDraft = keep === "canonical" ? current.canonicalDraft : current.legacyDraft;
  try {
    if (keep === "legacy") {
      storage.setItem(keys[0], JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        draft: getPersistableDraft(selectedDraft),
      } satisfies PersistedCreateItemDraft));
    }
    storage.removeItem(keys[1]);
    return { status: "saved", draft: selectedDraft };
  } catch {
    return { status: "unavailable", draft: null };
  }
};

export const readCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
): CreateItemState | null => {
  return readCreateItemDraftRecovery(owner).draft;
};

export const saveCreateItemDraftIfUnchanged = (
  owner: CreateItemDraftOwner | null | undefined,
  draft: CreateItemState,
  expectedDraft?: CreateItemState | null,
): CreateItemDraftWriteResult => {
  const key = getCreateItemDraftStorageKey(owner);
  const storage = getStorage();
  if (!key || !storage) return { status: "unavailable", draft: null };
  try {
    const recovery = readCreateItemDraftRecovery(owner);
    if (!recovery.available) return { status: "unavailable", draft: null };
    if (recovery.hasConflict) return { status: "conflict", draft: recovery.legacyDraft };
    const existingDraft = recovery.canonicalDraft || recovery.legacyDraft;
    if (existingDraft) {
      const matchesExpected = expectedDraft !== undefined &&
        createItemDraftsMatch(existingDraft, expectedDraft);
      const matchesIncoming = createItemDraftsMatch(existingDraft, draft);
      if (!matchesExpected && !matchesIncoming) {
        return { status: "conflict", draft: existingDraft };
      }
    } else if (expectedDraft) {
      return { status: "conflict", draft: null };
    }

    if (!hasMeaningfulCreateItemDraft(draft)) {
      for (const candidateKey of getCreateItemDraftStorageKeys(owner)) storage.removeItem(candidateKey);
      return { status: "saved", draft: null };
    }
    const value: PersistedCreateItemDraft = {
      version: 1,
      savedAt: Date.now(),
      draft: getPersistableDraft(draft),
    };
    storage.setItem(key, JSON.stringify(value));
    // Remove the old physical key only after the canonical copy is durable.
    for (const candidateKey of getCreateItemDraftStorageKeys(owner).slice(1)) {
      storage.removeItem(candidateKey);
    }
    return { status: "saved", draft };
  } catch {
    return { status: "unavailable", draft: null };
  }
};

export const saveCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
  draft: CreateItemState,
  expectedDraft?: CreateItemState | null,
): boolean => saveCreateItemDraftIfUnchanged(owner, draft, expectedDraft).status === "saved";

/** Explicitly replaces the exact saved draft shown to the user, in one write. */
export const replaceCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
  draft: CreateItemState,
  expectedExistingDraft: CreateItemState,
): CreateItemDraftWriteResult => {
  const key = getCreateItemDraftStorageKey(owner);
  const storage = getStorage();
  if (!key || !storage) return { status: "unavailable", draft: null };
  try {
    const recovery = readCreateItemDraftRecovery(owner);
    if (!recovery.available) return { status: "unavailable", draft: null };
    const current = recovery.canonicalDraft || recovery.legacyDraft;
    if (recovery.hasConflict || !current || !createItemDraftsMatch(current, expectedExistingDraft)) {
      return { status: "conflict", draft: current };
    }
    if (!hasMeaningfulCreateItemDraft(draft)) {
      return { status: "unavailable", draft: null };
    }
    storage.setItem(key, JSON.stringify({
      version: 1,
      savedAt: Date.now(),
      draft: getPersistableDraft(draft),
    } satisfies PersistedCreateItemDraft));
    for (const candidateKey of getCreateItemDraftStorageKeys(owner).slice(1)) {
      storage.removeItem(candidateKey);
    }
    return { status: "saved", draft };
  } catch {
    return { status: "unavailable", draft: null };
  }
};

export type CreateItemDraftClearStatus = "cleared" | "conflict" | "unavailable";

export type CreateItemDraftClearResult = {
  status: CreateItemDraftClearStatus;
  draft?: CreateItemState | null;
};

export const clearCreateItemDraftIfUnchanged = (
  owner: CreateItemDraftOwner | null | undefined,
  expectedDraft?: CreateItemState | null,
): CreateItemDraftClearResult => {
  const storage = getStorage();
  const keys = getCreateItemDraftStorageKeys(owner);
  if (!keys.length) return { status: "cleared" };
  if (!storage) return { status: "unavailable" };
  try {
    if (expectedDraft !== undefined) {
      const recovery = readCreateItemDraftRecovery(owner);
      if (!recovery.available) return { status: "unavailable" };
      const existingDrafts = [recovery.canonicalDraft, recovery.legacyDraft].filter(
        (candidate): candidate is CreateItemState => Boolean(candidate),
      );
      if (recovery.hasConflict || (expectedDraft === null
        ? existingDrafts.length > 0
        : existingDrafts.some((candidate) => !createItemDraftsMatch(candidate, expectedDraft)))) {
        return { status: "conflict", draft: recovery.canonicalDraft || recovery.legacyDraft };
      }
    }
    for (const key of keys) storage.removeItem(key);
    return { status: "cleared" };
  } catch {
    return { status: "unavailable" };
  }
};

export const clearCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
  expectedDraft?: CreateItemState | null,
): boolean => clearCreateItemDraftIfUnchanged(owner, expectedDraft).status === "cleared";

export const createItemDraftsMatch = (
  left: CreateItemState | null | undefined,
  right: CreateItemState | null | undefined,
): boolean => {
  if (!left || !right) return left === right;
  return JSON.stringify(getPersistableDraft(left)) ===
    JSON.stringify(getPersistableDraft(right));
};
