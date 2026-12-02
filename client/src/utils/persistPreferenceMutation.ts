import isEqual from "lodash/isEqual";
import type PouchDB from "pouchdb-browser";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  type MonitorSettingsType,
  type PreferencesType,
  type QuickLinkType,
} from "../types";
import { applyPouchAudit } from "./pouchAudit";
import { isLegacyPreferencesDoc } from "./dbUtils";
import { preferencesClusterLoadFallback } from "../store/preferencesSlice";
import { applyOrderedIdMoves } from "./applyOrderedIdMoves";

type PreferenceDocumentId =
  | typeof PREFERENCES_POUCH_ID
  | typeof QUICK_LINKS_POUCH_ID
  | typeof MONITOR_SETTINGS_POUCH_ID;

export type QuickLinkMutation = {
  additions: QuickLinkType[];
  updates: Array<{ id: string; fields: Partial<QuickLinkType> }>;
  removals: string[];
  orderBefore?: string[];
  order?: string[];
};

const MAX_ATTEMPTS = 4;
const now = () => new Date().toISOString();
const isNotFound = (error: unknown) => {
  const value = error as { status?: number | string; name?: string };
  return value?.status === 404 || value?.status === "404" || value?.name === "not_found";
};
const isConflict = (error: unknown) => {
  const value = error as { status?: number | string; name?: string };
  return value?.status === 409 || value?.status === "409" || value?.name === "conflict";
};

export function diffQuickLinks(
  before: QuickLinkType[],
  after: QuickLinkType[],
): QuickLinkMutation {
  const beforeById = new Map(before.map((link) => [link.id, link]));
  const afterById = new Map(after.map((link) => [link.id, link]));
  const additions: QuickLinkType[] = [];
  const updates: QuickLinkMutation["updates"] = [];
  const removals = before.filter((link) => !afterById.has(link.id)).map((link) => link.id);

  for (const link of after) {
    const previous = beforeById.get(link.id);
    if (!previous) {
      additions.push(link);
      continue;
    }
    const fields = Object.fromEntries(
      Object.entries(link).filter(([key, value]) =>
        !isEqual((previous as unknown as Record<string, unknown>)[key], value),
      ),
    ) as Partial<QuickLinkType>;
    if (Object.keys(fields).length) updates.push({ id: link.id, fields });
  }

  const beforeOrder = before.map((link) => link.id);
  const afterOrder = after.map((link) => link.id);
  return {
    additions,
    updates,
    removals,
    ...(isEqual(beforeOrder, afterOrder)
      ? {}
      : { orderBefore: beforeOrder, order: afterOrder }),
  };
}

export function applyQuickLinkMutation(
  current: QuickLinkType[],
  mutation: QuickLinkMutation,
): QuickLinkType[] {
  const removed = new Set(mutation.removals);
  const next = current
    .filter((link) => !removed.has(link.id))
    .map((link) => {
      const update = mutation.updates.find((candidate) => candidate.id === link.id);
      return update ? { ...link, ...update.fields } : link;
    });
  const existing = new Set(next.map((link) => link.id));
  for (const addition of mutation.additions) {
    if (!existing.has(addition.id)) {
      next.push(addition);
      existing.add(addition.id);
    }
  }
  if (!mutation.order) return next;
  const orderedIds = applyOrderedIdMoves(
    mutation.orderBefore ?? mutation.order,
    mutation.order,
    next.map((link) => link.id),
  );
  const byId = new Map(next.map((link) => [link.id, link]));
  return orderedIds.map((id) => byId.get(id)!).filter(Boolean);
}

/** Read the winning doc, patch only authored content, skip no-ops, then boundedly retry 409s. */
export async function persistPreferenceDocMutation<T>(
  db: PouchDB.Database,
  id: PreferenceDocumentId,
  mutate: (current: T) => T,
  defaultValue: T,
  canCommit: () => boolean = () => true,
): Promise<Record<string, unknown> | undefined> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (!canCommit()) throw new Error("Settings save is no longer active.");
    let existing: Record<string, unknown> | undefined;
    try {
      existing = await db.get<Record<string, unknown>>(id);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }

    const field = id === PREFERENCES_POUCH_ID
      ? "preferences"
      : id === QUICK_LINKS_POUCH_ID
        ? "quickLinks"
        : "monitorSettings";
    const saved = existing?.[field];
    let fallback: unknown = defaultValue;
    if (!existing && id !== PREFERENCES_POUCH_ID) {
      try {
        const legacy = await db.get<Record<string, unknown>>(PREFERENCES_POUCH_ID);
        if (isLegacyPreferencesDoc(legacy)) {
          const legacyValue = legacy[field];
          const validLegacyValue = field === "quickLinks"
            ? Array.isArray(legacyValue)
            : legacyValue !== null && typeof legacyValue === "object" && !Array.isArray(legacyValue);
          if (validLegacyValue) fallback = legacyValue;
        }
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
    const current = (saved ?? fallback) as T;
    const nextContent = mutate(current);
    if (isEqual(saved ?? fallback, nextContent)) return undefined;
    if (!canCommit()) throw new Error("Settings save is no longer active.");

    const timestamp = now();
    const next = {
      ...(existing ?? { _id: id, createdAt: timestamp }),
      [field]: nextContent,
      docType: existing?.docType ?? (
        id === PREFERENCES_POUCH_ID ? "preferences" :
          id === QUICK_LINKS_POUCH_ID ? "quickLinks" : "monitorSettings"
      ),
      updatedAt: timestamp,
    };
    const audited = applyPouchAudit(existing, next, { isNew: !existing });
    try {
      if (!canCommit()) throw new Error("Settings save is no longer active.");
      const result = await db.put(audited);
      return { ...audited, _rev: result.rev };
    } catch (error) {
      lastError = error;
      if (!isConflict(error) || attempt === MAX_ATTEMPTS - 1) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Settings save failed");
}

export const defaultPreferencesValue = preferencesClusterLoadFallback.preferences;
export const defaultQuickLinksValue = preferencesClusterLoadFallback.quickLinks;
export const defaultMonitorSettingsValue = preferencesClusterLoadFallback.monitorSettings;

export const mergeSettingsFields = <T extends Record<string, unknown>>(
  current: T,
  patch: Partial<T>,
): T => ({ ...current, ...patch });

export type PreferenceMutationValues = {
  preferences?: Partial<PreferencesType>;
  monitorSettings?: Partial<MonitorSettingsType>;
  /** Firebase mirror work is acknowledged independently from the PouchDB document. */
  monitorSettingsFirebase?: Partial<MonitorSettingsType>;
  quickLinks?: QuickLinkMutation[];
};
