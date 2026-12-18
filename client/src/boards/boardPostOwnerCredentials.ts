type StoredBoardPostOwnerCredential = {
  boardId: string;
  credential: string;
  expiresAt: number;
};

const STORAGE_PREFIX = "worshipsync_board_post_owner:";
const CREDENTIAL_PATTERN = /^bpo_[A-Za-z0-9_-]{43}$/;

const storageKey = (aliasId: string, postDocId: string) =>
  `${STORAGE_PREFIX}${encodeURIComponent(aliasId)}:${encodeURIComponent(postDocId)}`;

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
  ) {
    return false;
  }
  const value: StoredBoardPostOwnerCredential = { boardId, credential, expiresAt };
  try {
    window.sessionStorage.setItem(storageKey(aliasId, postDocId), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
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
  if (typeof window === "undefined" || !aliasId || !postDocId || !boardId) {
    return "";
  }
  const key = storageKey(aliasId, postDocId);
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return "";
    const stored = JSON.parse(raw) as Partial<StoredBoardPostOwnerCredential>;
    if (
      stored.boardId !== boardId ||
      typeof stored.credential !== "string" ||
      !CREDENTIAL_PATTERN.test(stored.credential) ||
      !Number.isFinite(stored.expiresAt) ||
      Number(stored.expiresAt) <= now
    ) {
      window.sessionStorage.removeItem(key);
      return "";
    }
    return stored.credential;
  } catch {
    return "";
  }
};

export const removeBoardPostOwnerCredential = (aliasId: string, postDocId: string) => {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(storageKey(aliasId, postDocId));
  } catch {
    // Private browsing or disabled storage does not change server authorization.
  }
};
