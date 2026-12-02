import type { DBOverlay, OverlayInfo } from "../types";
import isEqual from "lodash/isEqual";
import { applyPouchAudit } from "./pouchAudit";

const POUCH_CONFLICT_STATUS = 409;
const OVERLAY_PUT_MAX_ATTEMPTS = 4;
const overlaySaveQueues = new WeakMap<object, Map<string, Promise<DBOverlay>>>();

export type OverlayDocDb = {
  get: (id: string) => Promise<unknown>;
  put: (doc: unknown) => Promise<{ rev?: string } | unknown>;
};

export const isPouchConflict = (e: unknown): boolean =>
  typeof e === "object" &&
  e !== null &&
  "status" in e &&
  (e as { status?: number }).status === POUCH_CONFLICT_STATUS;

const persistOverlayMutation = async (
  db: OverlayDocDb,
  overlay: Pick<OverlayInfo, "id"> & Partial<OverlayInfo>,
  canCommit: () => boolean = () => true,
): Promise<DBOverlay> => {
  let lastError: unknown;

  for (let attempt = 0; attempt < OVERLAY_PUT_MAX_ATTEMPTS; attempt++) {
    if (!canCommit()) throw new Error("Overlay save is no longer active.");
    const dbOverlay = (await db.get(`overlay-${overlay.id}`)) as DBOverlay;
    const {
      _id: _ignoredId,
      _rev: _ignoredRev,
      docType: _ignoredDocType,
      createdAt: _ignoredCreatedAt,
      createdBy: _ignoredCreatedBy,
      updatedAt: _ignoredUpdatedAt,
      updatedBy: _ignoredUpdatedBy,
      ...overlayFields
    } = overlay as OverlayInfo & Partial<DBOverlay>;
    if (!canCommit()) throw new Error("Overlay save is no longer active.");
    if (Object.entries(overlayFields).every(([key, value]) =>
      isEqual((dbOverlay as unknown as Record<string, unknown>)[key], value),
    )) return dbOverlay;
    const merged = applyPouchAudit(
      dbOverlay,
      {
        ...dbOverlay,
        ...overlayFields,
        _id: dbOverlay._id,
        _rev: dbOverlay._rev,
        docType: dbOverlay.docType,
        updatedAt: new Date().toISOString(),
      },
      { isNew: false },
    ) as DBOverlay;

    try {
      if (!canCommit()) throw new Error("Overlay save is no longer active.");
      const result = await db.put(merged);
      const rev =
        typeof result === "object" && result !== null && "rev" in result
          ? (result as { rev?: string }).rev
          : undefined;
      return rev ? { ...merged, _rev: rev } : merged;
    } catch (e) {
      lastError = e;
      if (isPouchConflict(e) && attempt < OVERLAY_PUT_MAX_ATTEMPTS - 1) {
        continue;
      }
      throw e;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Overlay save failed");
};

/** Keep same-document authored saves in invocation order on one local handle. */
export const persistExistingOverlayDoc = (
  db: OverlayDocDb,
  overlay: Pick<OverlayInfo, "id"> & Partial<OverlayInfo>,
  canCommit: () => boolean = () => true,
): Promise<DBOverlay> => {
  const database = db as object;
  const id = `overlay-${overlay.id}`;
  const queue = overlaySaveQueues.get(database) ?? new Map<string, Promise<DBOverlay>>();
  const previous = queue.get(id);
  const save = (previous ? previous.catch(() => undefined) : Promise.resolve())
    .then(() => persistOverlayMutation(db, overlay, canCommit));
  queue.set(id, save);
  overlaySaveQueues.set(database, queue);
  void save.finally(() => {
    if (queue.get(id) !== save) return;
    queue.delete(id);
    if (queue.size === 0) overlaySaveQueues.delete(database);
  }).catch(() => undefined);
  return save;
};
