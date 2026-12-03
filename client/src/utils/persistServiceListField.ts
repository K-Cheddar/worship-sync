import isEqual from "lodash/isEqual";
import type { DBItemListDetails, ServiceItem } from "../types";
import { isPouchConflict } from "./persistOverlayDoc";
import {
  reconcileOutlineItems,
  type OutlineMoveIntent,
} from "./outlineSync";
import { applyOrderedIdMutation } from "./applyOrderedIdMoves";

const SERVICE_LIST_PUT_MAX_ATTEMPTS = 4;

type FieldValue = ServiceItem[] | string[];
type QueuedFieldSave = {
  document: DBItemListDetails;
  didWrite: boolean;
  intent: FieldValue;
};
type FieldSaveQueue = { pending?: Promise<QueuedFieldSave>; lastWritten?: QueuedFieldSave };

const savesByDatabase = new WeakMap<ServiceListFieldDb, Map<string, FieldSaveQueue>>();
const saveVersionsByDatabase = new WeakMap<ServiceListFieldDb, Map<string, number>>();

export type ServiceListFieldDb = {
  get: (id: string) => Promise<unknown>;
  put: (doc: DBItemListDetails) => Promise<{ rev?: string } | unknown>;
};

export class ServiceListConflictError extends Error {
  constructor(readonly remoteItems: ServiceItem[]) {
    super("The outline changed in another session while local edits were pending");
    this.name = "ServiceListConflictError";
  }
}

export type ServiceListSaveResult = {
  document: DBItemListDetails;
  didWrite: boolean;
};

const resultRevision = (result: unknown) =>
  typeof result === "object" && result !== null && "rev" in result
    ? (result as { rev?: string }).rev
    : undefined;

const updatedDocument = <K extends "items" | "overlays">(
  current: DBItemListDetails,
  field: K,
  value: K extends "items" ? ServiceItem[] : string[],
) => {
  const document = { ...current } as DBItemListDetails & { outlineMoveIntent?: unknown };
  delete document.outlineMoveIntent;
  return {
    ...document,
    [field]: value,
    updatedAt: new Date().toISOString(),
  } as DBItemListDetails;
};

/** Serialize writes for one field while keeping each intention bound to its
 * outline, database and baseline. PouchDB selects the saved winner; this
 * writer only replays the current authored snapshot onto that winner. */
function persistServiceListField<K extends "items" | "overlays">(
  db: ServiceListFieldDb,
  listId: string,
  field: K,
  value: K extends "items" ? ServiceItem[] : string[],
  baseline?: FieldValue,
  isCurrent = () => true,
  moveIntents: OutlineMoveIntent[] = [],
): Promise<ServiceListSaveResult> {
  let saves = savesByDatabase.get(db);
  if (!saves) {
    saves = new Map();
    savesByDatabase.set(db, saves);
  }
  let versions = saveVersionsByDatabase.get(db);
  if (!versions) {
    versions = new Map();
    saveVersionsByDatabase.set(db, versions);
  }

  const key = JSON.stringify([listId, field]);
  const version = (versions.get(key) ?? 0) + 1;
  versions.set(key, version);
  const queue = saves.get(key) ?? {};
  saves.set(key, queue);
  const previous = queue.pending;
  const saving = (previous?.catch(() => undefined) ?? Promise.resolve(undefined)).then(() =>
    persistServiceListFieldNow(
      db,
      listId,
      field,
      value,
      queue.lastWritten?.didWrite
        ? queue.lastWritten.intent
        : baseline,
      isCurrent,
      () => versions?.get(key) === version,
      moveIntents,
    ),
  );
  queue.pending = saving;
  return saving.then(result => {
    if (result.didWrite) queue.lastWritten = { ...result, intent: value };
    return { document: result.document, didWrite: result.didWrite };
  }).finally(() => {
    if (saves?.get(key) === queue && queue.pending === saving) {
      saves.delete(key);
      if (versions?.get(key) === version) versions.delete(key);
    }
  });
}

async function persistServiceListFieldNow<K extends "items" | "overlays">(
  db: ServiceListFieldDb,
  listId: string,
  field: K,
  value: K extends "items" ? ServiceItem[] : string[],
  baseline?: FieldValue,
  isCurrent = () => true,
  isLatest = () => true,
  moveIntents: OutlineMoveIntent[] = [],
): Promise<QueuedFieldSave> {
  let lastError: unknown;

  for (let attempt = 0; attempt < SERVICE_LIST_PUT_MAX_ATTEMPTS; attempt += 1) {
    if (!isCurrent()) throw new Error("The outline save session ended");
    // A normal get returns PouchDB's current winning revision. Losing leaves
    // are retained for recovery and never participate in ordinary saves.
    const current = await db.get(listId) as DBItemListDetails;
    if (!isLatest()) return { document: current, didWrite: false, intent: value };

    let nextValue = value;
    if (field === "items" && baseline) {
      const reconciled = reconcileOutlineItems(
        baseline as ServiceItem[],
        value as ServiceItem[],
        (current.items ?? []) as ServiceItem[],
        undefined,
        moveIntents,
      );
      if (reconciled.kind === "conflict") {
        throw new ServiceListConflictError(reconciled.remoteItems);
      }
      nextValue = reconciled.items as typeof value;
    } else if (field === "overlays" && baseline) {
      nextValue = applyOrderedIdMutation(
        baseline as string[],
        value as string[],
        (current.overlays ?? []) as string[],
      ) as typeof value;
    }

    const savedValue = current[field] ?? [];
    if (isEqual(savedValue, nextValue)) {
      return { document: current, didWrite: false, intent: value };
    }

    const next = updatedDocument(current, field, nextValue);
    try {
      if (!isCurrent()) throw new Error("The outline save session ended");
      if (!isLatest()) return { document: current, didWrite: false, intent: value };
      const result = await db.put(next);
      const rev = resultRevision(result);
      return { document: rev ? { ...next, _rev: rev } : next, didWrite: true, intent: value };
    } catch (error) {
      lastError = error;
      if (!isLatest()) return { document: current, didWrite: false, intent: value };
      if (isPouchConflict(error) && attempt < SERVICE_LIST_PUT_MAX_ATTEMPTS - 1) continue;
      throw error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Service outline save failed");
}

export const persistServiceListItemsWithResult = (
  db: ServiceListFieldDb,
  listId: string,
  items: ServiceItem[],
  baseline?: ServiceItem[],
  isCurrent?: () => boolean,
  moveIntents?: OutlineMoveIntent[],
) => persistServiceListField(db, listId, "items", items, baseline, isCurrent, moveIntents);

export const persistServiceListItems = async (
  db: ServiceListFieldDb,
  listId: string,
  items: ServiceItem[],
  baseline?: ServiceItem[],
  isCurrent?: () => boolean,
  moveIntents?: OutlineMoveIntent[],
) => (await persistServiceListItemsWithResult(db, listId, items, baseline, isCurrent, moveIntents)).document;

export const persistServiceListOverlaysWithResult = (
  db: ServiceListFieldDb,
  listId: string,
  overlays: string[],
  isCurrent?: () => boolean,
  baseline?: string[],
) => persistServiceListField(db, listId, "overlays", overlays, baseline, isCurrent);

export const persistServiceListOverlays = async (
  db: ServiceListFieldDb,
  listId: string,
  overlays: string[],
  isCurrent?: () => boolean,
  baseline?: string[],
) => (await persistServiceListOverlaysWithResult(db, listId, overlays, isCurrent, baseline)).document;
