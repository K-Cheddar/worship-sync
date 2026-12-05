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
};

export const buildCreateItemDraftOwner = ({
  churchId,
  userId,
  hostId,
  sessionKind,
  databaseKey,
  context,
}: {
  churchId?: string | null;
  userId?: string | null;
  hostId?: string | null;
  sessionKind?: string | null;
  databaseKey?: string | null;
  context: CreateItemDraftContext;
}): CreateItemDraftOwner => ({
  churchId: churchId || "",
  accountId: userId?.trim() || (hostId ? `${sessionKind || "session"}:${hostId}` : ""),
  databaseKey: databaseKey || "demo",
  context,
});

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
  if (!owner?.churchId || !owner.accountId || !owner.context) return null;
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
    (draft.timerType === "timer" || draft.timerType === "countdown");
};

export const readCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
): CreateItemState | null => {
  const key = getCreateItemDraftStorageKey(owner);
  const storage = getStorage();
  if (!key || !storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PersistedCreateItemDraft>;
    if (value.version !== 1 || !isValidDraft(value.draft)) {
      storage.removeItem(key);
      return null;
    }
    const draft: CreateItemState = {
      ...initialCreateItemState,
      ...value.draft,
      draftId: 0,
      lyricsImportCandidates: [],
      lyricsImportError: "",
    };
    return hasMeaningfulCreateItemDraft(draft) ? draft : null;
  } catch {
    return null;
  }
};

export const saveCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
  draft: CreateItemState,
): boolean => {
  const key = getCreateItemDraftStorageKey(owner);
  const storage = getStorage();
  if (!key || !storage) return false;
  try {
    if (!hasMeaningfulCreateItemDraft(draft)) {
      storage.removeItem(key);
      return true;
    }
    const value: PersistedCreateItemDraft = {
      version: 1,
      savedAt: Date.now(),
      draft: getPersistableDraft(draft),
    };
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

export const clearCreateItemDraft = (
  owner: CreateItemDraftOwner | null | undefined,
): boolean => {
  const key = getCreateItemDraftStorageKey(owner);
  const storage = getStorage();
  if (!key) return true;
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

export const createItemDraftsMatch = (
  left: CreateItemState,
  right: CreateItemState,
): boolean => JSON.stringify(getPersistableDraft(left)) ===
  JSON.stringify(getPersistableDraft(right));
