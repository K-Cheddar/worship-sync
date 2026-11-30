const CONTENT_DATABASE_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,198}$/;

export const toWorshipSyncContentDbName = (contentDatabaseKey) => {
  const key = String(contentDatabaseKey || "").trim().toLowerCase();
  if (!CONTENT_DATABASE_KEY_PATTERN.test(key)) {
    const error = new Error("Invalid content database key.");
    error.statusCode = 400;
    throw error;
  }
  return key.startsWith("worship-sync-") ? key : `worship-sync-${key}`;
};
