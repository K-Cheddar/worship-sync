const CONTENT_DATABASE_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,198}$/;
const RESERVED_CONTENT_DATABASE_NAMES = new Set([
  "worship-sync-boards",
  "worship-sync-bibles",
]);

// CouchDB permits `$` in database names, while content keys reject it. This
// keeps tenant board databases in a namespace content databases cannot use.
export const WORSHIP_SYNC_TENANT_BOARDS_DB_PREFIX = "worship-sync-$boards-";

export const toWorshipSyncContentDbName = (contentDatabaseKey) => {
  const key = String(contentDatabaseKey || "").trim().toLowerCase();
  if (!CONTENT_DATABASE_KEY_PATTERN.test(key)) {
    const error = new Error("Invalid content database key.");
    error.statusCode = 400;
    throw error;
  }
  const databaseName = key.startsWith("worship-sync-") ? key : `worship-sync-${key}`;
  if (RESERVED_CONTENT_DATABASE_NAMES.has(databaseName)) {
    const error = new Error("Content database key is reserved for a shared WorshipSync database.");
    error.statusCode = 400;
    throw error;
  }
  return databaseName;
};

/** Derive the boards database only from the canonical server tenant key. */
export const toWorshipSyncBoardsDbName = (contentDatabaseKey) => {
  const contentName = toWorshipSyncContentDbName(contentDatabaseKey);
  const canonicalKey = contentName.startsWith("worship-sync-")
    ? contentName.slice("worship-sync-".length)
    : contentName;
  return `${WORSHIP_SYNC_TENANT_BOARDS_DB_PREFIX}${canonicalKey}`;
};
