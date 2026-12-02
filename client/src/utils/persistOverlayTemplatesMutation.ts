import isEqual from "lodash/isEqual";
import type PouchDB from "pouchdb-browser";
import type {
  DBOverlayTemplates,
  DefaultTemplateIdsByType,
  OverlayType,
  SavedTemplate,
  TemplatesByType,
} from "../types";
import { applyPouchAudit } from "./pouchAudit";

const MAX_ATTEMPTS = 4;
const templateSaveQueues = new WeakMap<object, Promise<DBOverlayTemplates | null>>();
const OVERLAY_TYPES: OverlayType[] = [
  "participant",
  "stick-to-bottom",
  "qr-code",
  "image",
];

export type OverlayTemplatesMutation = {
  templatesByType?: Partial<TemplatesByType>;
  defaultTemplateIdsByType?: Partial<Record<OverlayType, string | undefined>>;
};

const isNotFound = (error: unknown) => {
  const value = error as { status?: number | string; name?: string };
  return value?.status === 404 || value?.status === "404" || value?.name === "not_found";
};

const isConflict = (error: unknown) => {
  const value = error as { status?: number | string; name?: string };
  return value?.status === 409 || value?.status === "409" || value?.name === "conflict";
};

const emptyTemplates = (): TemplatesByType => ({
  participant: [],
  "stick-to-bottom": [],
  "qr-code": [],
  image: [],
});

/** Apply only explicitly changed template categories to the latest PouchDB winner. */
async function persistOverlayTemplatesMutationNow(
  db: PouchDB.Database,
  mutation: OverlayTemplatesMutation,
  canCommit: () => boolean = () => true,
): Promise<DBOverlayTemplates | null> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (!canCommit()) throw new Error("Overlay template save is no longer active.");

    let current: DBOverlayTemplates | undefined;
    try {
      current = await db.get<DBOverlayTemplates>("overlay-templates");
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }

    const templatesByType = {
      ...emptyTemplates(),
      ...current?.templatesByType,
    } as TemplatesByType;
    const defaultTemplateIdsByType: DefaultTemplateIdsByType = {
      ...current?.defaultTemplateIdsByType,
    };
    let changed = false;

    for (const type of OVERLAY_TYPES) {
      if (mutation.templatesByType && Object.hasOwn(mutation.templatesByType, type)) {
        const next = mutation.templatesByType[type] as SavedTemplate[];
        if (!isEqual(templatesByType[type], next)) {
          templatesByType[type] = next;
          changed = true;
        }
      }
      if (mutation.defaultTemplateIdsByType && Object.hasOwn(mutation.defaultTemplateIdsByType, type)) {
        const next = mutation.defaultTemplateIdsByType[type];
        if (defaultTemplateIdsByType[type] !== next) {
          if (next === undefined) delete defaultTemplateIdsByType[type];
          else defaultTemplateIdsByType[type] = next;
          changed = true;
        }
      }
    }

    if (!changed) return null;
    if (!canCommit()) throw new Error("Overlay template save is no longer active.");

    const timestamp = new Date().toISOString();
    const candidate = {
      ...(current ?? {}),
      _id: "overlay-templates",
      ...(current?._rev ? { _rev: current._rev } : {}),
      templatesByType,
      defaultTemplateIdsByType,
      createdAt: current?.createdAt ?? timestamp,
      updatedAt: timestamp,
    } as DBOverlayTemplates;
    const next = applyPouchAudit(
      current,
      candidate,
      { isNew: !current },
    ) as unknown as DBOverlayTemplates;

    try {
      if (!canCommit()) throw new Error("Overlay template save is no longer active.");
      const result = await db.put(next);
      return { ...next, _rev: result.rev };
    } catch (error) {
      if (!isConflict(error) || attempt === MAX_ATTEMPTS - 1) throw error;
    }
  }

  return null;
}

/** Serialize explicit template mutations in the order they were authored. */
export function persistOverlayTemplatesMutation(
  db: PouchDB.Database,
  mutation: OverlayTemplatesMutation,
  canCommit: () => boolean = () => true,
): Promise<DBOverlayTemplates | null> {
  const database = db as object;
  const previous = templateSaveQueues.get(database);
  const save = (previous ? previous.catch(() => null) : Promise.resolve(null))
    .then(() => persistOverlayTemplatesMutationNow(db, mutation, canCommit));
  templateSaveQueues.set(database, save);
  void save.finally(() => {
    if (templateSaveQueues.get(database) === save) templateSaveQueues.delete(database);
  }).catch(() => undefined);
  return save;
}
