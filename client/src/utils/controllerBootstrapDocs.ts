import type PouchDB from "pouchdb-browser";
import { preferencesClusterLoadFallback } from "../store/preferencesSlice";
import type {
  DBItemLists,
  DBMonitorSettingsDoc,
  DBPreferences,
  DBQuickLinksDoc,
  PreferencesType,
} from "../types";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
} from "../types";
import { loadPreferencesBundle, type PreferencesBundle } from "./dbUtils";
import { isPouchConflict } from "./persistOverlayDoc";

type PouchDocumentError = {
  status?: number | string;
  name?: string;
};

const isPouchNotFound = (error: unknown) => {
  const pouchError = error as PouchDocumentError;
  return (
    pouchError?.status === 404 ||
    pouchError?.status === "404" ||
    pouchError?.name === "not_found"
  );
};

/** Read the PouchDB winner. Empty or missing registries stay read-only during
 * Controller hydration; new churches receive initial docs from server-side
 * provisioning before the church is exposed to clients. */
export async function loadItemListsDoc(
  db: PouchDB.Database,
): Promise<DBItemLists | undefined> {
  try {
    return await db.get("ItemLists") as DBItemLists;
  } catch (error) {
    if (!isPouchNotFound(error)) throw error;
    return undefined;
  }
}

const putIfMissing = async (
  db: PouchDB.Database,
  id: string,
  factory: () => Record<string, unknown>,
  canCreate: () => boolean,
) => {
  try {
    await db.get(id);
  } catch (error) {
    if (!isPouchNotFound(error)) throw error;
    if (!canCreate()) return;
    try {
      await db.put(factory());
    } catch (putError) {
      const pouchError = putError as PouchDocumentError;
      const conflict = pouchError?.status === 409 || pouchError?.name === "conflict";
      if (!conflict) throw putError;
    }
  }
};

/**
 * Load preferences cluster. If the preferences doc is confirmed missing, write
 * defaults (plus empty subsidiary docs) and return them. Invalid existing docs
 * and non-404 failures are not overwritten — they throw so the caller can use
 * session-only fallback without clobbering remote data.
 */
export async function loadOrCreatePreferencesBundle(
  db: PouchDB.Database,
  canCreate: () => boolean = () => false,
): Promise<PreferencesBundle | undefined> {
  let preferencesMissing = false;
  try {
    await db.get(PREFERENCES_POUCH_ID);
  } catch (error) {
    if (!isPouchNotFound(error)) throw error;
    preferencesMissing = true;
  }

  if (preferencesMissing) {
    if (!canCreate()) return;
    const now = new Date().toISOString();
    const defaults = preferencesClusterLoadFallback;
    const preferences = {
      ...defaults.preferences,
    } as PreferencesType;

    try {
      await db.put({
        _id: PREFERENCES_POUCH_ID,
        preferences,
        createdAt: now,
        updatedAt: now,
        docType: "preferences",
      } satisfies Omit<DBPreferences, "_rev">);
    } catch (error) {
      if (!isPouchConflict(error)) throw error;
    }

    await putIfMissing(
      db,
      QUICK_LINKS_POUCH_ID,
      () =>
        ({
          _id: QUICK_LINKS_POUCH_ID,
          quickLinks: [...defaults.quickLinks],
          createdAt: now,
          updatedAt: now,
          docType: "quickLinks",
        }) satisfies Omit<DBQuickLinksDoc, "_rev">,
      canCreate,
    );

    await putIfMissing(
      db,
      MONITOR_SETTINGS_POUCH_ID,
      () =>
        ({
          _id: MONITOR_SETTINGS_POUCH_ID,
          monitorSettings: { ...defaults.monitorSettings },
          createdAt: now,
          updatedAt: now,
          docType: "monitorSettings",
        }) satisfies Omit<DBMonitorSettingsDoc, "_rev">,
      canCreate,
    );

  }

  return loadPreferencesBundle(db);
}
