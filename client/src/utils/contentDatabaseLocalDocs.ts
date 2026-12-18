const APP_REPLICATION_MARKER_ID = "_local/worship-sync-initial-content-replication-v1";

const KNOWN_POUCH_LOCAL_DOCUMENTS = new Set([
  APP_REPLICATION_MARKER_ID,
  "_local/worshipsync-denied-content",
  "_local/compaction",
  "_local/purges",
  "_local/_pouch_dependentDbs",
  "_local/purgeSeq",
  "_local/lastSeq",
]);

export const isKnownLocalControlDocument = (id: string) =>
  KNOWN_POUCH_LOCAL_DOCUMENTS.has(id) ||
  /^_local\/[A-Za-z0-9._]{22}==$/.test(id) ||
  /^_local\/doc_.+$/.test(id);
