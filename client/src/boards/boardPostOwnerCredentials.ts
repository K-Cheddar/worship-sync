type StoredBoardPostOwnerCredential = {
  boardId: string;
  credential: string;
  expiresAt: number;
};

const STORAGE_PREFIX = "worshipsync_board_post_owner:";
const CREDENTIAL_PATTERN = /^bpo_[A-Za-z0-9_-]{43}$/;
const volatileCredentials = new Map<string, StoredBoardPostOwnerCredential>();

const storagePrefix = (aliasId: string) =>
  `${STORAGE_PREFIX}${encodeURIComponent(aliasId)}:`;

const storageKey = (aliasId: string, postDocId: string) =>
  `${storagePrefix(aliasId)}${encodeURIComponent(postDocId)}`;

const readStoredCredential = (
  key: string,
  boardId: string,
  now = Date.now(),
): string => {
  let stored: Partial<StoredBoardPostOwnerCredential> | undefined;
  try {
    const raw = window.sessionStorage.getItem(key);
    stored = raw
      ? JSON.parse(raw) as Partial<StoredBoardPostOwnerCredential>
      : volatileCredentials.get(key);
  } catch {
    stored = volatileCredentials.get(key);
  }
  if (!stored) return "";
  if (stored.boardId !== boardId) return "";
  if (
    typeof stored.credential !== "string" ||
    !CREDENTIAL_PATTERN.test(stored.credential) ||
    !Number.isFinite(stored.expiresAt) ||
    Number(stored.expiresAt) <= now
  ) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Expired data is removed from the in-memory fallback below.
    }
    volatileCredentials.delete(key);
    return "";
  }
  return stored.credential;
};

export const storeBoardPostOwnerCredential = ({
  aliasId,
  postDocId,
  boardId,
  credential,
  expiresAt,
}: {
  aliasId: string;
  postDocId: string;
  boardId: string;
  credential: string;
  expiresAt: number;
}) => {
  if (
    typeof window === "undefined" ||
    !aliasId ||
    !postDocId ||
    !boardId ||
    !CREDENTIAL_PATTERN.test(credential) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now()
  ) return false;
  const value: StoredBoardPostOwnerCredential = { boardId, credential, expiresAt };
  const key = storageKey(aliasId, postDocId);
  volatileCredentials.set(key, value);
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The in-memory fallback keeps same-tab edits available when storage is blocked.
  }
  return true;
};

export const getBoardPostOwnerCredential = ({
  aliasId,
  postDocId,
  boardId,
  now = Date.now(),
}: {
  aliasId: string;
  postDocId: string;
  boardId: string;
  now?: number;
}) => {
  if (typeof window === "undefined" || !aliasId || !postDocId || !boardId) return "";
  return readStoredCredential(storageKey(aliasId, postDocId), boardId, now);
};

export const getBoardPostOwnerCredentialsForBoard = ({
  aliasId,
  boardId,
  now = Date.now(),
  limit = 100,
}: {
  aliasId: string;
  boardId: string;
  now?: number;
  limit?: number;
}): Record<string, string> => {
  if (typeof window === "undefined" || !aliasId || !boardId) return {};
  const prefix = storagePrefix(aliasId);
  const credentials: Record<string, string> = {};
  const keys = new Set<string>(volatileCredentials.keys());
  try {
    for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = window.sessionStorage.key(index);
      if (key) keys.add(key);
    }
  } catch {
    // sessionStorage may throw while being enumerated. Keep scanning the
    // volatile keys collected above so active-tab credentials remain usable.
  }
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const encodedPostDocId = key.slice(prefix.length);
    let postDocId = "";
    try {
      postDocId = decodeURIComponent(encodedPostDocId);
    } catch {
      try {
        window.sessionStorage.removeItem(key);
      } catch {
        // A malformed storage key does not invalidate other in-memory entries.
      }
      continue;
    }
    const credential = readStoredCredential(key, boardId, now);
    if (!postDocId || !credential) continue;
    credentials[postDocId] = credential;
    if (Object.keys(credentials).length >= Math.max(1, limit)) break;
  }
  return credentials;
};

export const removeBoardPostOwnerCredential = (aliasId: string, postDocId: string) => {
  if (typeof window === "undefined") return;
  try {
    const key = storageKey(aliasId, postDocId);
    volatileCredentials.delete(key);
    window.sessionStorage.removeItem(key);
  } catch {
    // Private browsing or disabled storage does not change server authorization.
  }
};
