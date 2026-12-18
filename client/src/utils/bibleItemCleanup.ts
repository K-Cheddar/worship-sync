import type { DBItem, DBItemListDetails, DBItemLists } from "../types";
import { isCapacitorNative } from "./environment";

export const BIBLE_ITEM_CLEANUP_GRACE_PERIOD_MS = 60 * 60 * 1000;
export const MAX_BIBLE_ITEM_CLEANUP_RETRY_DELAY_MS = 2_147_483_647;
const NATIVE_BIBLE_CLEANUP_BATCH_SIZE = 16;

type DeleteUnusedBibleItemsOptions = {
  db: PouchDB.Database;
  bibleItems: DBItem[];
  /** Rechecked across async boundaries; return false while writes or sync are active. */
  canRun?: () => boolean;
};

export type BibleItemCleanupOutcome = {
  deleted: number;
  /** Delay until the earliest recent orphan passes the grace period. */
  retryAfterMs: number | null;
};

const activeBibleCleanupByDatabase = new WeakMap<
  object,
  Promise<BibleItemCleanupOutcome | null>
>();
const delayedBibleCleanupRetries = new WeakMap<
  object,
  { owner: symbol; timer: ReturnType<typeof setTimeout> }
>();

const getBibleItemAge = (
  item: DBItem,
  now: number,
): { status: "recent" | "old" | "unknown"; retryAfterMs: number | null } => {
  const values = [item.createdAt, item.updatedAt].filter(
    (value) => value !== undefined,
  );
  if (values.length === 0 || values.some((value) => typeof value !== "string")) {
    return { status: "unknown", retryAfterMs: null };
  }
  const timestamps = (values as string[]).map((value) => Date.parse(value));
  if (timestamps.some((value) => !Number.isFinite(value))) {
    return { status: "unknown", retryAfterMs: null };
  }
  const latestTimestamp = Math.max(...timestamps);
  if (latestTimestamp > now - BIBLE_ITEM_CLEANUP_GRACE_PERIOD_MS) {
    return {
      status: "recent",
      retryAfterMs: latestTimestamp + BIBLE_ITEM_CLEANUP_GRACE_PERIOD_MS - now + 1,
    };
  }
  return { status: "old", retryAfterMs: null };
};

export const scheduleBibleItemCleanupRetry = (
  db: PouchDB.Database,
  owner: symbol,
  delayMs: number,
  retry: () => void,
) => {
  const existing = delayedBibleCleanupRetries.get(db);
  if (existing) clearTimeout(existing.timer);
  // Window.setTimeout converts its delay to a signed 32-bit integer. Longer
  // waits are split into bounded intervals; each wake-up rechecks document age.
  const boundedDelayMs = Number.isFinite(delayMs)
    ? Math.min(
        MAX_BIBLE_ITEM_CLEANUP_RETRY_DELAY_MS,
        Math.max(1, Math.ceil(delayMs)),
      )
    : MAX_BIBLE_ITEM_CLEANUP_RETRY_DELAY_MS;
  const entry = {
    owner,
    timer: setTimeout(() => {
      if (delayedBibleCleanupRetries.get(db) !== entry) return;
      delayedBibleCleanupRetries.delete(db);
      retry();
    }, boundedDelayMs),
  };
  delayedBibleCleanupRetries.set(db, entry);
};

export const cancelBibleItemCleanupRetry = (
  db: PouchDB.Database,
  owner?: symbol,
) => {
  const current = delayedBibleCleanupRetries.get(db);
  if (!current || (owner && current.owner !== owner)) return;
  clearTimeout(current.timer);
  delayedBibleCleanupRetries.delete(db);
};

/**
 * Delete Bible documents only when a complete persisted outline inventory
 * proves that no saved outline references them. The caller supplies the
 * per-document Bible candidates; a missing, malformed, or changing inventory
 * aborts the entire cleanup.
 *
 * Returns null when safety could not be established. Recent orphan documents
 * are returned as a retry delay; timestamp-uncertain documents are kept.
 */
export const deleteUnusedBibleItems = async ({
  db,
  bibleItems,
  canRun = () => true,
}: DeleteUnusedBibleItemsOptions): Promise<BibleItemCleanupOutcome | null> => {
  const active = activeBibleCleanupByDatabase.get(db);
  if (active) return active;

  const cleanup = (async (): Promise<BibleItemCleanupOutcome | null> => {
    try {
      if (!canRun()) return null;

      const lists = (await db.get("ItemLists")) as DBItemLists;
      if (!lists || typeof lists._rev !== "string" || !Array.isArray(lists.itemLists)) {
        return null;
      }

      const outlineIds: string[] = [];
      const seenOutlineIds = new Set<string>();
      for (const itemList of lists.itemLists) {
        if (!itemList || typeof itemList._id !== "string" || !itemList._id) {
          return null;
        }
        if (seenOutlineIds.has(itemList._id)) return null;
        seenOutlineIds.add(itemList._id);
        outlineIds.push(itemList._id);
      }

      const bibleById = new Map<string, DBItem>();
      for (const item of bibleItems) {
        if (item?.type !== "bible" || typeof item._id !== "string" || !item._id) {
          return null;
        }
        if (bibleById.has(item._id)) return null;
        bibleById.set(item._id, item);
      }
      if (bibleById.size === 0) return { deleted: 0, retryAfterMs: null };

      const keys = [...outlineIds, ...bibleById.keys()];
      const expectedIds = new Set(keys);
      if (expectedIds.size !== keys.length) return null;
      const outlineIdSet = new Set(outlineIds);
      const seenRowIds = new Set<string>();
      const seenOutlineDocs = new Set<string>();
      const referencedIds = new Set<string>();
      const bibleDocsById = new Map<string, Record<string, unknown>>();
      const batchSize = isCapacitorNative() ? NATIVE_BIBLE_CLEANUP_BATCH_SIZE : keys.length;
      let inventoryUpdateSequence: unknown;
      for (let offset = 0; offset < keys.length; offset += batchSize) {
        const pageKeys = keys.slice(offset, offset + batchSize);
        const page = (await db.allDocs({
          keys: pageKeys,
          include_docs: true,
          update_seq: true,
        })) as {
          rows: Array<{ id?: string; key?: string; doc?: unknown }>;
          update_seq?: unknown;
        };
        if (!Array.isArray(page.rows) || page.rows.length !== pageKeys.length || page.update_seq === undefined) {
          return null;
        }
        if (inventoryUpdateSequence === undefined) {
          inventoryUpdateSequence = page.update_seq;
        } else if (
          JSON.stringify(inventoryUpdateSequence) !== JSON.stringify(page.update_seq)
        ) {
          return null;
        }
        for (const row of page.rows) {
          const rowId = typeof row.id === "string"
            ? row.id
            : typeof row.key === "string"
              ? row.key
              : null;
          if (!rowId || !expectedIds.has(rowId) || seenRowIds.has(rowId)) return null;
          seenRowIds.add(rowId);
          if (!row.doc || typeof row.doc !== "object") continue;
          const doc = row.doc as Record<string, unknown>;
          if (doc._id !== rowId) return null;
          if (outlineIdSet.has(rowId)) {
            const outline = doc as DBItemListDetails;
            if (!Array.isArray(outline.items)) return null;
            seenOutlineDocs.add(rowId);
            for (const item of outline.items) {
              if (!item || typeof item._id !== "string" || !item._id) return null;
              referencedIds.add(item._id);
            }
          }
          if (bibleById.has(rowId)) bibleDocsById.set(rowId, doc);
        }
      }
      if (seenRowIds.size !== expectedIds.size) return null;
      if (seenOutlineDocs.size !== outlineIds.length) return null;

      const now = Date.now();
      let retryAfterMs: number | null = null;
      const candidates: Array<{ _id: string; _rev: string; _deleted: true }> = [];
      for (const id of bibleById.keys()) {
        const persisted = bibleDocsById.get(id) as DBItem | undefined;
        if (!persisted) continue;
        if (
          persisted._id !== id ||
          persisted.type !== "bible" ||
          typeof persisted._rev !== "string"
        ) {
          return null;
        }
        if (referencedIds.has(id)) continue;
        const age = getBibleItemAge(persisted, now);
        if (age.status === "recent") {
          retryAfterMs = retryAfterMs === null
            ? age.retryAfterMs
            : Math.min(retryAfterMs, age.retryAfterMs ?? retryAfterMs);
          continue;
        }
        if (age.status === "unknown") continue;
        candidates.push({ _id: id, _rev: persisted._rev, _deleted: true });
      }
      if (candidates.length === 0) {
        return { deleted: 0, retryAfterMs };
      }

      if (!canRun()) return null;
      const currentLists = (await db.get("ItemLists")) as DBItemLists;
      if (currentLists?._rev !== lists._rev || !canRun()) return null;
      const currentInfo = await db.info();
      if (
        JSON.stringify(currentInfo.update_seq) !== JSON.stringify(inventoryUpdateSequence) ||
        !canRun()
      ) {
        return null;
      }

      const writeBatchSize = isCapacitorNative() ? NATIVE_BIBLE_CLEANUP_BATCH_SIZE : candidates.length;
      let deleted = 0;
      for (let offset = 0; offset < candidates.length; offset += writeBatchSize) {
        if (!canRun()) return null;
        const results = await db.bulkDocs(candidates.slice(offset, offset + writeBatchSize));
        if (
          results.length !== Math.min(writeBatchSize, candidates.length - offset) ||
          results.some(
            (result) =>
              !("ok" in result) ||
              result.ok !== true ||
              ("error" in result && result.error),
          )
        ) {
          return null;
        }
        deleted += results.length;
      }
      return { deleted, retryAfterMs };
    } catch {
      // Missing, unreadable, or malformed outline inventory must never delete.
      return null;
    }
  })();

  activeBibleCleanupByDatabase.set(db, cleanup);
  try {
    return await cleanup;
  } finally {
    if (activeBibleCleanupByDatabase.get(db) === cleanup) {
      activeBibleCleanupByDatabase.delete(db);
    }
  }
};
