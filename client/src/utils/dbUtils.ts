import { discoverSongLibrary } from "./songLibraryDiscovery";
import {
  allDocsByKeysBatched,
  allDocsByRangeBatched,
  bulkDocsBatched,
} from "./nativeDatabaseQueries";
import isEqual from "lodash/isEqual";
import {
  beginSongLibraryRefresh,
  isCurrentSongLibraryRefresh,
} from "./songLibraryRefreshGeneration";
import {
  replaceSongLibrarySnapshot,
  updateAllFreeFormDocs,
  updateAllTimerDocs,
  updateAllBibleDocs,
} from "../store/allDocsSlice";
import { globalDb } from "../context/controllerInfo";
import {
  normalizeItemSlides,
  normalizeSongForPersistence,
} from "./activeItemSlides";
import { Cloudinary } from "@cloudinary/url-gen";
import {
  allDocsType,
  Box,
  CreditsInfo,
  CREDIT_HISTORY_ID_PREFIX,
  CREDITS_OUTLINE_INDEX_PREFIX,
  DBCredit,
  DBCredits,
  DBCreditHistory,
  getCreditDocId,
  getCreditsDocId,
  DBItem,
  DBItemListDetails,
  DBItemLists,
  DocType,
  DBOverlay,
  DBOverlayHistory,
  ItemSlideType,
  OverlayHistoryKey,
  getCreditHistoryDocId,
  getOverlayHistoryDocId,
  OVERLAY_HISTORY_ID_PREFIX,
  DBDoc,
  DBMediaRouteFoldersDoc,
  DBMonitorSettingsDoc,
  DBPreferences,
  DBQuickLinksDoc,
  MEDIA_ROUTE_FOLDERS_POUCH_ID,
  isControllerMediaRouteFoldersDocId,
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  MediaRouteKey,
  MonitorSettingsType,
  PreferencesType,
  QuickLinkType,
} from "../types";
import { formatItemInfo } from "./formatItemInfo";
import { formatSong, getFormattedSections } from "./overflow";

export { invalidateSongLibraryRefresh as invalidateLibraryRefresh } from "./songLibraryRefreshGeneration";

export {
  BIBLE_ITEM_CLEANUP_GRACE_PERIOD_MS,
  MAX_BIBLE_ITEM_CLEANUP_RETRY_DELAY_MS,
  cancelBibleItemCleanupRetry,
  deleteUnusedBibleItems,
  scheduleBibleItemCleanupRetry,
} from "./bibleItemCleanup";

/**
 * Returns a map of overlay id -> list of item list names that include that overlay.
 */
export const getOverlayUsageByList = async (
  db: PouchDB.Database,
): Promise<Map<string, string[]>> => {
  const usage = new Map<string, string[]>();
  const allItemLists: DBItemLists | undefined = await db.get("ItemLists");
  const itemLists = allItemLists?.itemLists || [];
  for (const itemList of itemLists) {
    try {
      const details: DBItemListDetails = await db.get(itemList._id);
      const overlayIds = details?.overlays || [];
      const name = details?.name ?? itemList.name;
      for (const id of overlayIds) {
        const existing = usage.get(id) ?? [];
        if (!existing.includes(name)) existing.push(name);
        usage.set(id, existing);
      }
    } catch {
      // skip missing or invalid list docs
    }
  }
  return usage;
};

/**
 * Returns a map of credit row id -> item list names whose credits index includes that id.
 */
export const getCreditUsageByList = async (
  db: PouchDB.Database,
): Promise<Map<string, string[]>> => {
  const usage = new Map<string, string[]>();
  const allItemLists: DBItemLists | undefined = await db.get("ItemLists");
  const itemLists = allItemLists?.itemLists || [];
  for (const itemList of itemLists) {
    try {
      const details: DBItemListDetails = await db.get(itemList._id);
      const name = details?.name ?? itemList.name;
      const indexDoc = (await db.get(
        getCreditsDocId(itemList._id),
      )) as DBCredits;
      const creditIds = indexDoc?.creditIds ?? [];
      for (const id of creditIds) {
        const existing = usage.get(id) ?? [];
        if (!existing.includes(name)) existing.push(name);
        usage.set(id, existing);
      }
    } catch {
      // missing credits index or list doc
    }
  }
  return usage;
};

export const getOverlaysByIds = async (
  db: PouchDB.Database,
  overlayIds: string[],
): Promise<DBOverlay[]> => {
  if (overlayIds.length === 0) return [];
  const keys = overlayIds.map((id) => `overlay-${id}`);
  const result = (await allDocsByKeysBatched<DBOverlay>(db, keys, {
    include_docs: true,
  })) as { rows: { doc?: DBOverlay }[] };
  return result.rows
    .filter((row) => row.doc != null)
    .map((row) => row.doc as DBOverlay);
};

export const getAllOverlayDocs = async (
  db: PouchDB.Database,
): Promise<DBOverlay[]> => {
  const result = (await allDocsByRangeBatched<DBOverlay>(db, {
    include_docs: true,
    startkey: "overlay-",
    endkey: "overlay-\uffff",
  })) as allDocsType;
  return result.rows
    .filter(
      (row) =>
        row.doc &&
        (row.doc as { _id: string })._id !== "overlay-templates" &&
        !(row.doc as { _id: string })._id.startsWith("overlay-history-"),
    )
    .map((row) => row.doc as DBOverlay);
};

/** Load all credit history docs and return a map of heading -> lines. */
export const getAllCreditsHistory = async (
  db: PouchDB.Database,
): Promise<Record<string, string[]>> => {
  const result = await allDocsByRangeBatched<DBCreditHistory>(db, {
    startkey: CREDIT_HISTORY_ID_PREFIX,
    endkey: CREDIT_HISTORY_ID_PREFIX + "\uffff",
    include_docs: true,
  });
  const map: Record<string, string[]> = {};
  for (const row of result.rows) {
    const doc = row.doc as DBCreditHistory | undefined;
    if (!doc || !Array.isArray(doc.lines)) continue;
    const heading =
      doc.heading ??
      decodeURIComponent(doc._id.slice(CREDIT_HISTORY_ID_PREFIX.length));
    map[heading] = doc.lines;
  }
  return map;
};

const sameOrderedStrings = (left: readonly string[] | undefined, right: readonly string[]) =>
  left?.length === right.length && right.every((value, index) => left[index] === value);

const creditWriteQueues = new WeakMap<PouchDB.Database, Map<string, Promise<void>>>();

const serializeCreditWrite = <T,>(
  db: PouchDB.Database,
  id: string,
  write: () => Promise<T>,
): Promise<T> => {
  const databaseQueue = creditWriteQueues.get(db) ?? new Map<string, Promise<void>>();
  const previous = databaseQueue.get(id) ?? Promise.resolve();
  const next = previous.then(write, write);
  const settled = next.then(() => undefined, () => undefined);
  databaseQueue.set(id, settled);
  creditWriteQueues.set(db, databaseQueue);
  void settled.then(() => {
    if (databaseQueue.get(id) !== settled) return;
    databaseQueue.delete(id);
    if (databaseQueue.size === 0) creditWriteQueues.delete(db);
  });
  return next;
};

/** Append explicitly authored history lines against each current winning document. */
export async function appendCreditHistoryLines(
  db: PouchDB.Database,
  additions: Record<string, string[]>,
  headings: string[],
  canCommit: () => boolean = () => true,
): Promise<void> {
  for (const heading of headings) {
    await putCreditHistoryDoc(db, heading, additions[heading] ?? [], [], canCommit);
  }
}

/** Apply authored history additions/removals without replacing unseen lines. */
export const putCreditHistoryDoc = async (
  db: PouchDB.Database,
  heading: string,
  lines: string[],
  baseline?: string[],
  canCommit: () => boolean = () => true,
): Promise<void> => {
  const id = getCreditHistoryDocId(heading);
  if (baseline && sameOrderedStrings(baseline, lines)) return;
  await serializeCreditWrite(db, id, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!canCommit()) return;
      let saved: (DBCreditHistory & { _rev: string }) | undefined;
      try {
        saved = await db.get<DBCreditHistory>(id);
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
      }
      const next = baseline
        ? [...new Set([
            ...(saved?.lines ?? []).filter(line => !baseline.includes(line) || lines.includes(line)),
            ...lines.filter(line => !baseline.includes(line)),
          ])].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" }))
        : lines;
      if (!saved && baseline && !next.length) return;
      if (saved && (baseline
        ? saved.lines.length === next.length && next.every(line => saved?.lines.includes(line))
        : sameOrderedStrings(saved.lines, next))) return;
      if (!canCommit()) return;
      try {
        if (saved && baseline && !next.length) {
          await db.remove(saved);
        } else {
          const now = new Date().toISOString();
          await db.put({
            ...(saved ?? { _id: id, heading, docType: "credit-history", createdAt: now }),
            lines: next,
            updatedAt: now,
          });
        }
        return;
      } catch (error) {
        if (!isPouchRevisionConflict(error) || attempt === 1) throw error;
      }
    }
  });
};

/** Remove a credit history doc by heading. Call when user deletes a history entry from the drawer. */
export const removeCreditHistoryDoc = async (
  db: PouchDB.Database,
  heading: string,
): Promise<void> => {
  const id = getCreditHistoryDocId(heading);
  try {
    const doc = await db.get(id);
    await db.remove(doc);
  } catch (e: unknown) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
};

/** Load all overlay history docs and return a map of key -> values. */
export const getAllOverlayHistory = async (
  db: PouchDB.Database,
): Promise<Record<string, string[]>> => {
  const result = await allDocsByRangeBatched<DBOverlayHistory>(db, {
    startkey: OVERLAY_HISTORY_ID_PREFIX,
    endkey: OVERLAY_HISTORY_ID_PREFIX + "\uffff",
    include_docs: true,
  });
  const map: Record<string, string[]> = {};
  for (const row of result.rows) {
    const doc = row.doc as DBOverlayHistory | undefined;
    if (!doc || !Array.isArray(doc.values)) continue;
    const key =
      doc.key ??
      decodeURIComponent(doc._id.slice(OVERLAY_HISTORY_ID_PREFIX.length));
    map[key] = doc.values;
  }
  return map;
};

/** Persist overlay history docs for the given keys. */
export const putOverlayHistoryDocs = async (
  db: PouchDB.Database,
  overlayHistory: Record<string, string[]>,
  keys: string[],
): Promise<void> => {
  const now = new Date().toISOString();
  for (const key of keys) {
    const values = overlayHistory[key];
    if (!values?.length) continue;
    const id = getOverlayHistoryDocId(key as OverlayHistoryKey);
    await serializeCreditWrite(db, id, async () => {
      let doc: DBOverlayHistory;
      try {
        const existing = (await db.get(id)) as DBOverlayHistory;
        if (existing.key === key && sameOrderedStrings(existing.values, values)) return;
        doc = {
          ...existing,
          key: key as OverlayHistoryKey,
          values,
          updatedAt: now,
        };
      } catch {
        doc = {
          _id: id,
          key: key as OverlayHistoryKey,
          values,
          createdAt: now,
          updatedAt: now,
          docType: "overlay-history",
        };
      }
      await db.put(doc);
    });
  }
};

/** Persist a single overlay history doc. */
export const putOverlayHistoryDoc = async (
  db: PouchDB.Database,
  key: string,
  values: string[],
): Promise<void> => {
  const id = getOverlayHistoryDocId(key as OverlayHistoryKey);
  await serializeCreditWrite(db, id, async () => {
    const now = new Date().toISOString();
    let doc: DBOverlayHistory;
    try {
      const existing = (await db.get(id)) as DBOverlayHistory;
      if (existing.key === key && sameOrderedStrings(existing.values, values)) return;
      doc = {
        ...existing,
        key: key as OverlayHistoryKey,
        values,
        updatedAt: now,
      };
    } catch {
      doc = {
        _id: id,
        key: key as OverlayHistoryKey,
        values,
        createdAt: now,
        updatedAt: now,
        docType: "overlay-history",
      };
    }
    await db.put(doc);
  });
};

/** Remove an overlay history doc by key. */
export const removeOverlayHistoryDoc = async (
  db: PouchDB.Database,
  key: string,
): Promise<void> => {
  const id = getOverlayHistoryDocId(key as OverlayHistoryKey);
  try {
    const doc = await db.get(id);
    await db.remove(doc);
  } catch (e: unknown) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
};

/** Winning credit documents for `creditIds`, in index order. */
export const getCreditDocsByIds = async (
  db: PouchDB.Database,
  outlineId: string,
  creditIds: string[],
): Promise<DBCredit[]> => {
  if (creditIds.length === 0) return [];
  const keys = creditIds.map((id) => getCreditDocId(outlineId, id));
  const result = (await allDocsByKeysBatched<DBCredit>(db, keys, {
    include_docs: true,
  })) as { rows: { doc?: DBCredit }[] };
  const byId = new Map<string, DBCredit>();
  for (const row of result.rows) {
    const doc = row.doc;
    if (doc && doc.id != null) {
      byId.set(doc.id, doc);
    }
  }
  return creditIds
    .map((id) => byId.get(id))
    .filter((doc): doc is DBCredit => doc != null);
};

export const creditInfoFromDoc = (doc: DBCredit): CreditsInfo => ({
  id: doc.id,
  heading: doc.heading,
  text: doc.text,
  hidden: doc.hidden,
  generatedBaselineText: doc.generatedBaselineText,
  generatedSource: doc.generatedSource,
  generatedTextOverridden: doc.generatedTextOverridden,
});

export const getCreditsByIds = async (
  db: PouchDB.Database,
  outlineId: string,
  creditIds: string[],
): Promise<CreditsInfo[]> => {
  const docs = await getCreditDocsByIds(db, outlineId, creditIds);
  return docs.map(creditInfoFromDoc);
};

/** All outline-scoped credit row docs in PouchDB, including orphans removed from the credits index. */
export const getAllCreditDocsForOutline = async (
  db: PouchDB.Database,
  outlineId: string,
): Promise<DBCredit[]> => {
  const prefix = `${CREDITS_OUTLINE_INDEX_PREFIX}${encodeURIComponent(outlineId)}-credit-`;
  const result = (await allDocsByRangeBatched<DBCredit>(db, {
    include_docs: true,
    startkey: prefix,
    endkey: `${prefix}\uffff`,
  })) as { rows: { doc?: DBCredit }[] };
  const docs: DBCredit[] = [];
  for (const row of result.rows) {
    const doc = row.doc;
    if (!doc || doc.id == null) continue;
    if (doc.docType != null && doc.docType !== "credit") continue;
    docs.push(doc);
  }
  return docs;
};

/**
 * If legacy `_id: "credits"` exists and this outline has no scoped index yet, copy the index
 * and each `credit-${id}` doc into outline-scoped docs. Leaves legacy docs in place.
 */
export const migrateLegacyCreditsToActiveOutlineIfNeeded = async (
  db: PouchDB.Database,
  outlineId: string,
  canCommit: () => boolean = () => true,
): Promise<void> => {
  const scopedId = getCreditsDocId(outlineId);
  try {
    await db.get(scopedId);
    return;
  } catch (e: unknown) {
    if ((e as { status?: number }).status !== 404) throw e;
    if ((e as { reason?: string }).reason === "deleted") return;
  }

  let legacyIndex: DBCredits;
  try {
    legacyIndex = (await db.get("credits")) as DBCredits;
  } catch (e: unknown) {
    if ((e as { status?: number }).status !== 404) throw e;
    return;
  }

  const creditIds = legacyIndex.creditIds ?? [];
  const now = new Date().toISOString();

  for (const creditId of creditIds) {
    if (!canCommit()) return;
    try {
      const legacy = await db.get<DBCredit>(`credit-${creditId}`);
      const newId = getCreditDocId(outlineId, creditId);
      const { _id: _legacyId, _rev: _legacyRev, ...rest } = legacy;
      if (!canCommit()) return;
      await db.put({ ...rest, _id: newId, outlineId, docType: "credit", updatedAt: now } as DBCredit);
    } catch (error) {
      if (!isPouchRevisionConflict(error) && (error as { status?: number }).status !== 404) throw error;
    }
  }

  if (!canCommit()) return;
  try {
    await db.put({
      _id: scopedId, outlineId, creditIds: [...creditIds],
      createdAt: now, updatedAt: now, docType: "credits",
    });
  } catch (error) {
    if (!isPouchRevisionConflict(error)) throw error;
  }
};

/** Ensure an empty outline-scoped credits index exists when there was no legacy doc to migrate. */
export const ensureCreditsIndexDoc = async (
  db: PouchDB.Database,
  outlineId: string,
): Promise<void> => {
  const scopedId = getCreditsDocId(outlineId);
  try {
    await db.get(scopedId);
    return;
  } catch (e: unknown) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
  const now = new Date().toISOString();
  try {
    await db.put({
      _id: scopedId,
      outlineId,
      creditIds: [],
      createdAt: now,
      updatedAt: now,
      docType: "credits",
    } as unknown as DBCredits);
  } catch (error) {
    if (!isPouchRevisionConflict(error)) throw error;
    // Another controller created the same outline index after our initial read.
    await db.get(scopedId);
  }
};

const isPouchRevisionConflict = (error: unknown) =>
  typeof error === "object"
  && error !== null
  && "status" in error
  && error.status === 409;

export class CreditDraftConflict extends Error {}

export class CreditDocumentIdentityConflict extends Error {}

/** A scoped credit row can be adopted only when both its key and owner fields agree. */
export function assertCreditDocumentIdentity(
  document: DBCredit,
  outlineId: string,
  creditId: string,
) {
  if (document._id !== getCreditDocId(outlineId, creditId) ||
      document.id !== creditId || document.outlineId !== outlineId ||
      (document.docType !== undefined && document.docType !== "credit")) {
    throw new CreditDocumentIdentityConflict("The saved credit belongs to a different document or outline.");
  }
}

/** Starter rows stay virtual until an operator explicitly edits that list. */
export async function persistStarterCreditRows(
  db: PouchDB.Database,
  outlineId: string,
  credits: readonly CreditsInfo[],
  canCommit: () => boolean,
): Promise<void> {
  if (!credits.length || !canCommit()) return;
  const keys = credits.map(credit => getCreditDocId(outlineId, credit.id));
  const { rows } = await allDocsByKeysBatched<DBCredit>(db, keys, { include_docs: true }) as {
    rows: Array<{ key: string; doc?: DBCredit; error?: string; value?: { deleted?: boolean } }>;
  };
  const missing = new Set<string>();
  rows.forEach((row, index) => {
    if (row.doc) assertCreditDocumentIdentity(row.doc, outlineId, credits[index].id);
    else if (row.error) missing.add(row.key);
  });
  const now = new Date().toISOString();
  const docs = credits.flatMap((credit, index) => missing.has(keys[index]) ? [{
    ...credit, _id: keys[index], outlineId, docType: "credit", createdAt: now, updatedAt: now,
  }] : []);
  if (!docs.length || !canCommit()) return;
  const results = await bulkDocsBatched(db, docs);
  for (const [index, result] of results.entries()) {
    if ("ok" in result) continue;
    if (result.name !== "conflict") throw result;

    // A competing create can win after the membership snapshot. Adopt it only
    // after verifying that the deterministic row still belongs to this outline.
    const existing = await db.get<DBCredit>(docs[index]._id);
    assertCreditDocumentIdentity(existing, outlineId, docs[index].id);
  }
}

/** Apply a credit patch to the current winner and acknowledge unchanged content as well. */
export const putCreditDoc = async (
  db: PouchDB.Database,
  outlineId: string,
  credit: Pick<CreditsInfo, "id"> & Partial<Omit<CreditsInfo, "id">>,
  options: { baseline?: CreditsInfo; canCommit?: () => boolean; onWritten?: () => void } = {},
): Promise<DBCredit | null> => {
  const docId = getCreditDocId(outlineId, credit.id);
  return serializeCreditWrite(db, docId, async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (options.canCommit?.() === false) return null;
        const saved: DBCredit = await db.get(docId);
        const existing = { ...saved };
        const hasField = (field: keyof CreditsInfo) =>
          Object.prototype.hasOwnProperty.call(credit, field);
        const baseline = options.baseline;
        if (baseline && (["heading", "text", "hidden"] as const).some(field =>
          hasField(field) && saved[field] !== baseline[field] && saved[field] !== credit[field])) {
          throw new CreditDraftConflict("This credit changed while you were editing it.");
        }
        if (hasField("heading")) existing.heading = credit.heading ?? "";
        if (hasField("text")) existing.text = credit.text ?? "";
        if (hasField("hidden")) existing.hidden = credit.hidden;
        if (hasField("generatedBaselineText")) {
          existing.generatedBaselineText = credit.generatedBaselineText;
        }
        if (hasField("generatedSource")) {
          existing.generatedSource = credit.generatedSource;
        }
        if (hasField("generatedTextOverridden")) {
          existing.generatedTextOverridden = credit.generatedTextOverridden;
        }
        if (existing.generatedBaselineText !== undefined && hasField("text")) {
          // Text edits are authoritative even if an older client omitted the explicit flag.
          existing.generatedTextOverridden = existing.text !== existing.generatedBaselineText;
        }
        if (isEqual(creditInfoFromDoc(saved), creditInfoFromDoc(existing))) return saved;
        existing.updatedAt = new Date().toISOString();
        try {
          if (options.canCommit?.() === false) return null;
          const result = await db.put(existing);
          options.onWritten?.();
          return { ...existing, ...(result?.rev ? { _rev: result.rev } : {}) };
        } catch (error) {
          if (!isPouchRevisionConflict(error) || attempt === 1) throw error;
        }
      }
      return null;
    } catch (e) {
      if (e instanceof CreditDraftConflict) throw e;
      console.error("putCreditDoc failed", credit.id, e);
      return null;
    }
  });
};

export type GeneratedCreditWriteResult = {
  doc: DBCredit;
  changed: boolean;
  textChanged: boolean;
  /** Present only when createIfMissing appended a new ID to the outline index. */
  addedToIndex?: boolean;
  /** True when createIfMissing persisted a previously missing credit row. */
  creditDocCreated?: boolean;
  indexDoc?: DBCredits;
};

/** Persist generated fields while preserving concurrent edits; optionally create/index a deterministic new row. */
export const putGeneratedCreditDoc = async (
  db: PouchDB.Database,
  outlineId: string,
  credit: Pick<CreditsInfo, "id" | "text"> & {
    generatedSource: string;
    /** Creates a visible generated credit when its deterministic ID is not stored yet. */
    createIfMissing?: boolean;
    heading?: string;
  },
): Promise<GeneratedCreditWriteResult | null> => {
  try {
    if (credit.createIfMissing && credit.heading === undefined) {
      throw new Error("A heading is required when creating a generated credit.");
    }
    const docId = getCreditDocId(outlineId, credit.id);
    let indexDoc: DBCredits | undefined;
    let addedToIndex: boolean | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let existing: DBCredit;
      let createdDoc = false;
      try {
        existing = (await db.get(docId)) as DBCredit;
      } catch (error) {
        if (
          !credit.createIfMissing
          || credit.heading === undefined
          || typeof error !== "object"
          || error === null
          || !("status" in error)
          || error.status !== 404
        ) {
          throw error;
        }
        const now = new Date().toISOString();
        existing = {
          _id: docId,
          outlineId,
          id: credit.id,
          heading: credit.heading,
          text: "",
          createdAt: now,
          updatedAt: now,
          docType: "credit",
        } as DBCredit;
        createdDoc = true;
      }

      if (credit.createIfMissing) {
        assertCreditDocumentIdentity(existing, outlineId, credit.id);
      }

      const textChanged = existing.text !== credit.text;
      const changed = textChanged
        || createdDoc
        || (credit.createIfMissing && existing.heading !== credit.heading)
        || existing.generatedBaselineText !== credit.text
        || existing.generatedSource !== credit.generatedSource
        || existing.generatedTextOverridden !== false;

      if (!changed) {
        if (!credit.createIfMissing) {
          return { doc: existing, changed: false, textChanged: false };
        }
        const indexResult = await appendCreditIdToIndex(db, outlineId, credit.id);
        return {
          doc: existing,
          changed: false,
          textChanged: false,
          addedToIndex: indexResult.added,
          creditDocCreated: false,
          ...(indexResult.added ? { indexDoc: indexResult.doc } : {}),
        };
      }

      if (credit.createIfMissing && credit.heading !== undefined) {
        existing.heading = credit.heading;
      }
      existing.text = credit.text;
      existing.generatedBaselineText = credit.text;
      existing.generatedSource = credit.generatedSource;
      existing.generatedTextOverridden = false;
      existing.updatedAt = new Date().toISOString();

      try {
        const result = await db.put(existing);
        const doc = {
          ...existing,
          ...(result?.rev ? { _rev: result.rev } : {}),
        } as DBCredit;
        if (credit.createIfMissing) {
          const indexResult = await appendCreditIdToIndex(db, outlineId, credit.id);
          addedToIndex = indexResult.added;
          indexDoc = indexResult.doc;
        }
        return {
          doc,
          changed: true,
          textChanged,
          ...(credit.createIfMissing
            ? {
                addedToIndex,
                creditDocCreated: createdDoc,
                ...(addedToIndex && indexDoc ? { indexDoc } : {}),
              }
            : {}),
        };
      } catch (error) {
        if (!isPouchRevisionConflict(error) || attempt === 1) throw error;
      }
    }
    return null;
  } catch (e) {
    console.error("putGeneratedCreditDoc failed", credit.id, e);
    return null;
  }
};

/** Add an ID to the latest outline index without replacing concurrent additions. */
async function appendCreditIdToIndex(
  db: PouchDB.Database,
  outlineId: string,
  creditId: string,
): Promise<{ doc: DBCredits; added: boolean }> {
  const indexId = getCreditsDocId(outlineId);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let index: DBCredits | undefined;
    try {
      index = await db.get<DBCredits>(indexId);
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
    }
    const creditIds = index?.creditIds ?? [];
    if (index && creditIds.includes(creditId)) return { doc: index, added: false };

    const now = new Date().toISOString();
    const next = {
      ...(index ?? { _id: indexId, outlineId, docType: "credits", createdAt: now }),
      creditIds: [...creditIds, creditId],
      updatedAt: now,
    } as DBCredits;
    try {
      const result = await db.put(next);
      return { doc: { ...next, ...(result?.rev ? { _rev: result.rev } : {}) }, added: true };
    } catch (error) {
      if (!isPouchRevisionConflict(error) || attempt === 2) throw error;
    }
  }
  throw new Error("Could not update the credits index.");
}

export const updateAllDocs = async (
  dispatch: Function,
  db: PouchDB.Database | undefined = globalDb,
  shouldApply: () => boolean = () => true,
): Promise<boolean> => {
  if (!db) return false;
  const refreshVersion = beginSongLibraryRefresh(db);
  try {
    // Discover IDs first so a library refresh never reads authored v2 slide bodies.
    const manifest = await allDocsByRangeBatched<DBItem>(db, { include_docs: false, update_seq: true });
    if (!Array.isArray(manifest.rows)) throw new Error("The item library manifest is incomplete.");
    const keys = manifest.rows.map((row) => row.id ?? row.key ?? (row.doc as DBItem | undefined)?._id)
        .filter((id): id is string => typeof id === "string" && !id.startsWith("song-v2:slide:"));
    const allDocs = (keys.length
      ? await allDocsByKeysBatched<DBItem>(db, keys, { include_docs: true })
      : { rows: [] }) as allDocsType;
    const rows = allDocs.rows ?? [];
    const rowsByKey = new Map(rows.map((row) => [
      row.key ?? row.id ?? (row.doc as DBItem | undefined)?._id,
      row,
    ]));
    if (rows.length !== keys.length || keys.some((key) => {
      const row = rowsByKey.get(key);
      return !row || (!("error" in row && row.error === "not_found") && !row.doc);
    })) {
      throw new Error("The item library document scan was incomplete.");
    }
    if (typeof manifest.update_seq === "string" || typeof manifest.update_seq === "number") {
      const changes = await (db.changes({
        since: manifest.update_seq,
        limit: 1,
        include_docs: false,
      }) as unknown as Promise<{ results: unknown[] }>);
      if (changes.results.length > 0) return false;
    }
    const songLibrary = discoverSongLibrary(rows.map((row) => row.doc));
    const { songs: allSongs, diagnostics, activatedSongIds } = songLibrary;

    const allFreeFormDocs = rows
      .filter((row) => (row.doc as any)?.type === "free")
      .map((row) => row.doc as DBItem);

    const allTimers = rows
      .filter((row) => (row.doc as any)?.type === "timer")
      .map((row) => row.doc as DBItem);

    const allBibles = rows
      .filter((row) => (row.doc as any)?.type === "bible")
      .map((row) => row.doc as DBItem);

    if (!shouldApply() || !isCurrentSongLibraryRefresh(db, refreshVersion)) return false;

    dispatch(replaceSongLibrarySnapshot({ songs: allSongs, diagnostics, activatedSongIds }));
    if (diagnostics.length) console.warn("Incomplete v2 song library projections", diagnostics);
    dispatch(updateAllFreeFormDocs(allFreeFormDocs));
    dispatch(updateAllTimerDocs(allTimers));
    dispatch(updateAllBibleDocs(allBibles));
    return true;
  } catch (error) {
    console.error("Failed to save all docs", error);
    return false;
  }
};

export const formatAllDocs = async (
  db: PouchDB.Database,
  cloud: Cloudinary,
) => {
  if (!db) return;
  try {
    const allDocs: allDocsType = (await allDocsByRangeBatched<DBItem>(db, {
      include_docs: true,
    })) as allDocsType;

    const itemDocuments = allDocs.rows.filter(
      (row) =>
        (row.doc as any)?.type === "song" ||
        (row.doc as any)?.type === "free" ||
        (row.doc as any)?.type === "timer" ||
        (row.doc as any)?.type === "bible",
    );

    for (const item of itemDocuments) {
      try {
        const formattedItem = formatItemInfo(item.doc as DBItem, cloud);
        const updatedItem = {
          ...item.doc,
          name: formattedItem.name,
          background: formattedItem.background,
          arrangements: formattedItem.arrangements,
          selectedArrangement: formattedItem.selectedArrangement,
          ...(formattedItem.type === "song" ? {} : { slides: formattedItem.slides }),
          monitorLayout: formattedItem.monitorLayout,
          timerInfo: formattedItem.timerInfo,
          bibleInfo: formattedItem.bibleInfo,
          shouldSendTo: formattedItem.shouldSendTo,
          updatedAt: new Date().toISOString(),
        };
        if (item.doc) {
          await db.put(
            formattedItem.type === "song"
              ? normalizeSongForPersistence(updatedItem as DBItem)
              : updatedItem,
          );
        }
      } catch (error) {
        console.error("Failed to format item", error);
      }
    }
  } catch (error) {
    console.error("Failed to format all items", error);
  }
};

export const formatAllSongs = async (
  db: PouchDB.Database,
  cloud: Cloudinary,
) => {
  if (!db) return;
  try {
    const allDocs: allDocsType = (await allDocsByRangeBatched<DBItem>(db, {
      include_docs: true,
    })) as allDocsType;
    const allSongs = allDocs.rows
      .filter((row) => (row.doc as any)?.type === "song")
      .map((row) => row.doc as DBItem);

    for (const song of allSongs) {
      const retrievedSong = (await db.get(song._id)) as DBItem;
      const formattedItem = formatItemInfo(retrievedSong, cloud);
      const formattedSong = formatSong(formattedItem);
      const updatedItem: DBItem = {
        ...retrievedSong,
        name: formattedSong.name,
        background: formattedSong.background,
        arrangements: formattedSong.arrangements,
        selectedArrangement: formattedSong.selectedArrangement,
        timerInfo: formattedSong.timerInfo,
        bibleInfo: formattedSong.bibleInfo,
        updatedAt: new Date().toISOString(),
      };
      await db.put(normalizeSongForPersistence(updatedItem));
    }
  } catch (error) {
    console.error("Failed to format all songs", error);
  }
};

/**
 * Migration function to add formattedSections to all existing free form items.
 * This should be run once to migrate existing data.
 */
export const migrateFreeFormItemsToFormattedSections = async (
  db: PouchDB.Database,
) => {
  if (!db) return;
  try {
    const allDocs: allDocsType = (await allDocsByRangeBatched<DBItem>(db, {
      include_docs: true,
    })) as allDocsType;

    const allFreeFormItems = allDocs.rows
      .filter((row) => (row.doc as any)?.type === "free")
      .map((row) => row.doc as DBItem);

    let migratedCount = 0;
    let skippedCount = 0;

    for (const item of allFreeFormItems) {
      try {
        // Skip if already has formattedSections
        if (item.formattedSections && item.formattedSections.length > 0) {
          skippedCount++;
          continue;
        }

        // Get the item with all its data
        const fullItem: DBItem = await db.get(item._id);

        // Calculate formattedSections from existing slides
        // For free form items, selectedBox is typically 1 (the text box)
        const selectedBox = 1;
        const formattedSections = getFormattedSections(
          fullItem.slides || [],
          selectedBox,
        );

        // Update the item with formattedSections
        const updatedItem: DBItem = {
          ...fullItem,
          formattedSections,
          updatedAt: new Date().toISOString(),
        };

        await db.put(updatedItem);
        migratedCount++;
        console.log(`Migrated item: ${fullItem.name}`);
      } catch (error) {
        console.error(`Failed to migrate item ${item._id}:`, error);
      }
    }

    console.log(
      `Migration complete: ${migratedCount} items migrated, ${skippedCount} items skipped`,
    );
    return { migratedCount, skippedCount };
  } catch (error) {
    console.error("Failed to migrate free form items", error);
    throw error;
  }
};

/** Old scale to new: stored value was (fontSize * 200/4.5) px; new stored value is fontSize in px = old * 4.5 */
const FONT_SIZE_MIGRATION_FACTOR = 4.5;

function migrateBoxFontSize(box: { fontSize?: number }): { fontSize?: number } {
  if (box.fontSize == null) return box;
  return {
    ...box,
    fontSize: Math.round(box.fontSize * FONT_SIZE_MIGRATION_FACTOR),
  };
}

function migrateSlideFontSizes(slide: ItemSlideType): ItemSlideType {
  return {
    ...slide,
    boxes: slide.boxes?.map(
      (b) => migrateBoxFontSize(b) as ItemSlideType["boxes"][0],
    ),
    monitorCurrentBandBoxes: slide.monitorCurrentBandBoxes?.map(
      (b) => migrateBoxFontSize(b) as ItemSlideType["boxes"][0],
    ),
    monitorNextBandBoxes: slide.monitorNextBandBoxes?.map(
      (b) => migrateBoxFontSize(b) as ItemSlideType["boxes"][0],
    ),
  };
}

/**
 * Migration: convert item box font sizes from multiplier scale to stored pixels.
 * Old: fontSize * (200/4.5) = display px. New: fontSize is stored as px (old * 4.5).
 * Run once per database to convert existing items to pixel-stored font sizes.
 */
export const migrateFontSizesToPixels = async (
  db: PouchDB.Database,
): Promise<{ migratedCount: number; errorCount: number }> => {
  if (!db) return { migratedCount: 0, errorCount: 0 };
  try {
    const allDocs: allDocsType = (await allDocsByRangeBatched<DBItem>(db, {
      include_docs: true,
    })) as allDocsType;
    const itemRows = allDocs.rows.filter(
      (row) =>
        (row.doc as { type?: string })?.type === "song" ||
        (row.doc as { type?: string })?.type === "free" ||
        (row.doc as { type?: string })?.type === "timer" ||
        (row.doc as { type?: string })?.type === "bible",
    );
    let migratedCount = 0;
    let errorCount = 0;
    for (const row of itemRows) {
      const doc = row.doc as DBItem;
      if (!doc) continue;
      try {
        const migrated: DBItem = {
          ...doc,
          slides: (doc.slides ?? []).map(migrateSlideFontSizes),
          arrangements: (doc.arrangements ?? []).map((arr) => ({
            ...arr,
            slides: (arr.slides ?? []).map(migrateSlideFontSizes),
          })),
          updatedAt: new Date().toISOString(),
        };
        const updated = migrated.type === "song"
          ? normalizeSongForPersistence(migrated)
          : normalizeItemSlides(migrated);
        await db.put(updated);
        migratedCount++;
      } catch (e) {
        console.error("migrateFontSizesToPixels item failed", doc?._id, e);
        errorCount++;
      }
    }
    console.log(
      `migrateFontSizesToPixels: ${migratedCount} items updated, ${errorCount} errors`,
    );
    return { migratedCount, errorCount };
  } catch (error) {
    console.error("migrateFontSizesToPixels failed", error);
    throw error;
  }
};

const FONT_SONG_FIRST_SLIDE = 180;
const FONT_SONG_REST = 108;
const FONT_BIBLE_FIRST_SLIDE = 180;
const FONT_BIBLE_BOX1 = 108;
const FONT_BIBLE_BOX2 = 90;
const FONT_FREE_ALL = 108;
const FONT_TIMER_ALL = 180;

function setBoxFontSize(box: Box, px: number): Box {
  return { ...box, fontSize: px };
}

function migrateSlideFontSizesToDefaults(
  slide: ItemSlideType,
  itemType: string,
  slideIndex: number,
): ItemSlideType {
  const boxes = slide.boxes ?? [];
  if (itemType === "song") {
    const px = slideIndex === 0 ? FONT_SONG_FIRST_SLIDE : FONT_SONG_REST;
    return {
      ...slide,
      boxes: boxes.map((b) => setBoxFontSize(b, px)),
    };
  }
  if (itemType === "bible") {
    if (slideIndex === 0) {
      return {
        ...slide,
        boxes: boxes.map((b) => setBoxFontSize(b, FONT_BIBLE_FIRST_SLIDE)),
      };
    }
    const newBoxes = boxes.map((b, i) => {
      if (i === 1) return setBoxFontSize(b, FONT_BIBLE_BOX1);
      if (i === 2) return setBoxFontSize(b, FONT_BIBLE_BOX2);
      return b;
    });
    return { ...slide, boxes: newBoxes };
  }
  if (itemType === "free") {
    return {
      ...slide,
      boxes: boxes.map((b) => setBoxFontSize(b, FONT_FREE_ALL)),
    };
  }
  if (itemType === "timer") {
    return {
      ...slide,
      boxes: boxes.map((b) => setBoxFontSize(b, FONT_TIMER_ALL)),
    };
  }
  return slide;
}

/**
 * Migration: set font sizes to default values by item type.
 * Songs: 1st slide 180px, rest 100px. Bible: 1st slide 180px; rest boxes[1]=100, boxes[2]=90.
 * Free form: all boxes 100px. Timers: all boxes 180px.
 * Processes in batches of 40; pauses 3s after each batch. Logs each document updated.
 */
export const migrateFontSizesToDefaults = async (
  db: PouchDB.Database,
): Promise<{ migratedCount: number; errorCount: number }> => {
  if (!db) return { migratedCount: 0, errorCount: 0 };
  try {
    const allDocs: allDocsType = (await allDocsByRangeBatched<DBItem>(db, {
      include_docs: true,
    })) as allDocsType;
    const itemRows = allDocs.rows.filter(
      (row) =>
        (row.doc as { type?: string })?.type === "song" ||
        (row.doc as { type?: string })?.type === "free" ||
        (row.doc as { type?: string })?.type === "timer" ||
        (row.doc as { type?: string })?.type === "bible",
    );
    let migratedCount = 0;
    let errorCount = 0;
    for (const row of itemRows) {
      const doc = row.doc as DBItem;
      if (!doc) continue;
      const itemType = doc.type;
      try {
        const migrated: DBItem = {
          ...doc,
          slides: (doc.slides ?? []).map((slide, i) =>
            migrateSlideFontSizesToDefaults(slide, itemType, i),
          ),
          arrangements: (doc.arrangements ?? []).map((arr) => ({
            ...arr,
            slides: (arr.slides ?? []).map((slide, i) =>
              migrateSlideFontSizesToDefaults(slide, itemType, i),
            ),
          })),
          updatedAt: new Date().toISOString(),
        };
        const updated = migrated.type === "song"
          ? normalizeSongForPersistence(migrated)
          : normalizeItemSlides(migrated);
        await db.put(updated);
        migratedCount++;
        console.log(
          `migrateFontSizesToDefaults: updated ${doc._id} (${itemType}) "${doc.name}"`,
        );
      } catch (e) {
        console.error("migrateFontSizesToDefaults item failed", doc?._id, e);
        errorCount++;
      }
    }
    console.log(
      `migrateFontSizesToDefaults: ${migratedCount} documents updated, ${errorCount} errors`,
    );
    return { migratedCount, errorCount };
  } catch (error) {
    console.error("migrateFontSizesToDefaults failed", error);
    throw error;
  }
};

const ITEM_TYPES = ["song", "free", "bible", "timer", "image"] as const;

function isPouchNotFound(e: unknown): boolean {
  const err = e as { status?: number | string; name?: string };
  return (
    err?.status === 404 || err?.status === "404" || err?.name === "not_found"
  );
}

const DEFAULT_MONITOR_SETTINGS: MonitorSettingsType = {
  showClock: true,
  showTimer: true,
  showNextSlide: false,
  clockFontSize: 75,
  timerFontSize: 75,
  timerId: null,
};

export function isLegacyPreferencesDoc(
  doc: Record<string, unknown>,
): doc is Record<string, unknown> & {
  preferences: PreferencesType;
  quickLinks: QuickLinkType[];
  monitorSettings: MonitorSettingsType;
  mediaRouteFolders?: Partial<Record<MediaRouteKey, string | null>>;
} {
  return (
    Object.prototype.hasOwnProperty.call(doc, "quickLinks") &&
    Array.isArray(doc.quickLinks)
  );
}

async function pouchGetOrNull(
  db: PouchDB.Database,
  id: string,
): Promise<Record<string, unknown> | null> {
  try {
    return (await db.get(id)) as Record<string, unknown>;
  } catch (e) {
    if (isPouchNotFound(e)) return null;
    throw e;
  }
}

export type PreferencesBundle = {
  preferences: PreferencesType;
  quickLinks: QuickLinkType[];
  monitorSettings: MonitorSettingsType;
  mediaRouteFolders: Partial<Record<MediaRouteKey, string | null>>;
};

/**
 * Load preferences cluster from Pouch. Uses split docs when present and falls back to
 * legacy monolithic fields for older databases.
 */
export const loadPreferencesBundle = async (
  db: PouchDB.Database,
): Promise<PreferencesBundle> => {
  const prefDoc = await pouchGetOrNull(db, PREFERENCES_POUCH_ID);
  if (!prefDoc || typeof prefDoc.preferences !== "object") {
    throw new Error("Missing or invalid preferences document");
  }
  const legacy = isLegacyPreferencesDoc(prefDoc);

  const qlDoc = (await pouchGetOrNull(
    db,
    QUICK_LINKS_POUCH_ID,
  )) as DBQuickLinksDoc | null;
  const monDoc = (await pouchGetOrNull(
    db,
    MONITOR_SETTINGS_POUCH_ID,
  )) as DBMonitorSettingsDoc | null;
  const foldDoc = (await pouchGetOrNull(
    db,
    MEDIA_ROUTE_FOLDERS_POUCH_ID,
  )) as DBMediaRouteFoldersDoc | null;

  let warnedMissing = false;
  const warnOnce = () => {
    if (warnedMissing) return;
    warnedMissing = true;
    console.warn(
      "[loadPreferencesBundle] Missing or invalid split preference docs. Falling back to legacy fields/defaults. Run migrateSplitPreferencesDocs(db) once per database.",
    );
  };

  const quickLinksFromSplit =
    qlDoc && Array.isArray(qlDoc.quickLinks) ? qlDoc.quickLinks : null;
  const monitorFromSplit =
    monDoc &&
    monDoc.monitorSettings &&
    typeof monDoc.monitorSettings === "object"
      ? monDoc.monitorSettings
      : null;
  const foldersFromSplit =
    foldDoc &&
    foldDoc.mediaRouteFolders &&
    typeof foldDoc.mediaRouteFolders === "object"
      ? foldDoc.mediaRouteFolders
      : null;

  let quickLinks: QuickLinkType[];
  if (quickLinksFromSplit) {
    quickLinks = quickLinksFromSplit;
  } else if (legacy) {
    quickLinks = (prefDoc.quickLinks as QuickLinkType[]) ?? [];
  } else {
    warnOnce();
    quickLinks = [];
  }

  let monitorSettings: MonitorSettingsType;
  if (monitorFromSplit) {
    monitorSettings = monitorFromSplit as MonitorSettingsType;
  } else if (legacy) {
    monitorSettings =
      (prefDoc.monitorSettings as MonitorSettingsType) ??
      DEFAULT_MONITOR_SETTINGS;
  } else {
    warnOnce();
    monitorSettings = { ...DEFAULT_MONITOR_SETTINGS };
  }

  let mediaRouteFolders: Partial<Record<MediaRouteKey, string | null>>;
  if (foldersFromSplit) {
    mediaRouteFolders = foldersFromSplit as Partial<
      Record<MediaRouteKey, string | null>
    >;
  } else if (legacy) {
    mediaRouteFolders = (prefDoc.mediaRouteFolders ?? {}) as Partial<
      Record<MediaRouteKey, string | null>
    >;
  } else {
    warnOnce();
    mediaRouteFolders = {};
  }

  return {
    preferences: prefDoc.preferences as PreferencesType,
    quickLinks,
    monitorSettings,
    mediaRouteFolders,
  };
};

export type MigrateSplitPreferencesDocsResult = {
  status: "skipped" | "migrated" | "ensured_subdocs";
  puts: number;
  message?: string;
};

/**
 * Split legacy monolithic `preferences` into four docs. Idempotent: no-op if already slim.
 * Run manually once per database (e.g. from devtools).
 */
export const migrateSplitPreferencesDocs = async (
  db: PouchDB.Database,
): Promise<MigrateSplitPreferencesDocsResult> => {
  if (!db) return { status: "skipped", puts: 0, message: "No db" };
  let puts = 0;
  try {
    const raw = (await db.get(PREFERENCES_POUCH_ID)) as Record<
      string,
      unknown
    > & { _rev: string };
    const now = new Date().toISOString();

    if (!isLegacyPreferencesDoc(raw)) {
      let ensured = 0;
      const ensureDoc = async <T extends DBDoc>(
        id: string,
        factory: () => Omit<T, "_rev">,
      ) => {
        try {
          await db.get(id);
        } catch (e) {
          if (!isPouchNotFound(e)) throw e;
          await db.put({ ...factory(), _id: id } as T);
          puts++;
          ensured++;
        }
      };

      await ensureDoc<DBQuickLinksDoc>(QUICK_LINKS_POUCH_ID, () => ({
        _id: QUICK_LINKS_POUCH_ID,
        quickLinks: [],
        createdAt: now,
        updatedAt: now,
        docType: "quickLinks",
      }));

      await ensureDoc<DBMonitorSettingsDoc>(MONITOR_SETTINGS_POUCH_ID, () => ({
        _id: MONITOR_SETTINGS_POUCH_ID,
        monitorSettings: { ...DEFAULT_MONITOR_SETTINGS },
        createdAt: now,
        updatedAt: now,
        docType: "monitorSettings",
      }));

      await ensureDoc<DBMediaRouteFoldersDoc>(
        MEDIA_ROUTE_FOLDERS_POUCH_ID,
        () => ({
          _id: MEDIA_ROUTE_FOLDERS_POUCH_ID,
          mediaRouteFolders: {},
          createdAt: now,
          updatedAt: now,
          docType: "mediaRouteFolders",
        }),
      );

      return {
        status: ensured > 0 ? "ensured_subdocs" : "skipped",
        puts,
        message:
          ensured > 0
            ? `Created ${ensured} missing subsidiary doc(s).`
            : "Already split; subsidiary docs present.",
      };
    }

    const preferences = raw.preferences as PreferencesType;
    const quickLinks = (raw.quickLinks as QuickLinkType[]) ?? [];
    const monitorSettings =
      (raw.monitorSettings as MonitorSettingsType) ?? DEFAULT_MONITOR_SETTINGS;
    const mediaRouteFolders = (raw.mediaRouteFolders ?? {}) as Partial<
      Record<MediaRouteKey, string | null>
    >;

    const putOrCreate = async <T extends DBDoc>(doc: Omit<T, "_rev"> | T) => {
      const id = (doc as { _id: string })._id;
      try {
        const prev = (await db.get(id)) as T & { _rev: string };
        await db.put({
          ...prev,
          ...doc,
          _rev: prev._rev,
          updatedAt: now,
        } as T);
      } catch (e) {
        if (!isPouchNotFound(e)) throw e;
        await db.put({
          ...doc,
          createdAt: now,
          updatedAt: now,
        } as T);
      }
      puts++;
    };

    await putOrCreate<DBQuickLinksDoc>({
      _id: QUICK_LINKS_POUCH_ID,
      quickLinks,
      docType: "quickLinks",
    });

    await putOrCreate<DBMonitorSettingsDoc>({
      _id: MONITOR_SETTINGS_POUCH_ID,
      monitorSettings,
      docType: "monitorSettings",
    });

    await putOrCreate<DBMediaRouteFoldersDoc>({
      _id: MEDIA_ROUTE_FOLDERS_POUCH_ID,
      mediaRouteFolders,
      docType: "mediaRouteFolders",
    });

    const slimPrefs: DBPreferences = {
      _id: PREFERENCES_POUCH_ID,
      _rev: raw._rev,
      preferences,
      updatedAt: now,
      docType: "preferences",
      ...(typeof raw.createdAt === "string"
        ? { createdAt: raw.createdAt }
        : {}),
    };
    await db.put(slimPrefs);
    puts++;

    return { status: "migrated", puts, message: "Split preferences cluster." };
  } catch (e) {
    if (isPouchNotFound(e)) {
      return { status: "skipped", puts: 0, message: "No preferences doc" };
    }
    throw e;
  }
};

function inferDocType(
  doc: PouchDB.Core.IdMeta & Record<string, unknown>,
): DocType {
  const id = doc._id;
  if (id === "allItems") return "allItems";
  if (id === "ItemLists") return "itemLists";
  if (id === "credits") return "credits";
  if (typeof id === "string" && id.startsWith(CREDITS_OUTLINE_INDEX_PREFIX)) {
    if (id.includes("-credit-")) return "credit";
    return "credits";
  }
  if (typeof id === "string" && id.startsWith("media-item:")) return "mediaItem";
  if (id === "media-folders") return "mediaFolders";
  if (id === "media-library-meta") return "mediaLibraryMeta";
  if (id === QUICK_LINKS_POUCH_ID) return "quickLinks";
  if (id === MONITOR_SETTINGS_POUCH_ID) return "monitorSettings";
  if (id === MEDIA_ROUTE_FOLDERS_POUCH_ID || isControllerMediaRouteFoldersDocId(id)) return "mediaRouteFolders";
  if (id === "preferences") return "preferences";
  if (id === "overlay-templates") return "overlayTemplates";
  if (id === "services") return "services";
  if (typeof id === "string" && id.startsWith(OVERLAY_HISTORY_ID_PREFIX))
    return "overlay-history";
  if (typeof id === "string" && id.startsWith(CREDIT_HISTORY_ID_PREFIX))
    return "credit-history";
  if (typeof id === "string" && id.startsWith("credit-")) return "credit";
  if (typeof id === "string" && id.startsWith("overlay-")) return "overlay";
  const type = doc.type as string | undefined;
  if (type === "heading") return "heading";
  if (type && ITEM_TYPES.includes(type as (typeof ITEM_TYPES)[number]))
    return "item";
  if (
    Array.isArray((doc as DBItemListDetails).items) &&
    Array.isArray((doc as DBItemListDetails).overlays) &&
    id !== "ItemLists"
  ) {
    return "itemListDetails";
  }
  return "unknown";
}

/**
 * Migration: set docType on every document that is missing it or has a wrong value.
 * Run once per database. Call from console or a one-off UI: migrateDocTypes(db).
 */
export const migrateDocTypes = async (
  db: PouchDB.Database,
): Promise<{
  updatedCount: number;
  errorCount: number;
  skippedCount: number;
}> => {
  if (!db) return { updatedCount: 0, errorCount: 0, skippedCount: 0 };
  try {
    const result = (await allDocsByRangeBatched<DBDoc>(db, { include_docs: true })) as allDocsType;
    let updatedCount = 0;
    let errorCount = 0;
    let skippedCount = 0;
    for (const row of result.rows) {
      const doc = row.doc as DBDoc | undefined;
      if (!doc || doc._id === "media" || doc._id.startsWith("_design/")) {
        skippedCount++;
        continue;
      }
      const inferred: DocType = inferDocType(doc);
      const current = doc.docType as DocType | undefined;
      if (current === inferred) {
        skippedCount++;
        continue;
      }
      try {
        await db.put({
          ...doc,
          docType: inferred,
          updatedAt: new Date().toISOString(),
        } as DBDoc);
        updatedCount++;
        console.log(`migrateDocTypes: set docType="${inferred}" on ${doc._id}`);
      } catch (e) {
        console.error(`migrateDocTypes failed for ${doc._id}`, e);
        errorCount++;
      }
    }
    console.log(
      `migrateDocTypes: ${updatedCount} updated, ${skippedCount} skipped, ${errorCount} errors`,
    );
    return { updatedCount, errorCount, skippedCount };
  } catch (error) {
    console.error("migrateDocTypes failed", error);
    throw error;
  }
};
