import type { Dispatch } from "@reduxjs/toolkit";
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
import { isLegacyPreferencesDoc } from "../utils/dbUtils";
import { applyQuickLinkMutation, type PreferenceMutationValues } from "../utils/persistPreferenceMutation";
import { preferencesClusterLoadFallback, preferencesSlice } from "./preferencesSlice";
import type { RootState } from "./store";

type SettingsStore = {
  dispatch: Dispatch;
  getState: () => RootState;
};

type SavedSettings = {
  preferences: PreferencesType;
  quickLinks: QuickLinkType[];
  monitorSettings: MonitorSettingsType;
};

const settingDocumentIds = [
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  MONITOR_SETTINGS_POUCH_ID,
];
const settingDocumentIdSet = new Set<string>(settingDocumentIds);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasSamePersistedValue = (left: unknown, right: unknown) =>
  isEqual(JSON.stringify(left), JSON.stringify(right));

async function readSavedSettings(db: PouchDB.Database): Promise<SavedSettings> {
  const { rows } = await db.allDocs<Record<string, unknown>>({
    keys: settingDocumentIds,
    include_docs: true,
  });
  const docs = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const doc = "doc" in row ? row.doc : undefined;
    if (doc && typeof doc._id === "string") docs.set(doc._id, doc);
  }

  const preferencesDoc = docs.get(PREFERENCES_POUCH_ID);
  const legacy = preferencesDoc && isLegacyPreferencesDoc(preferencesDoc)
    ? preferencesDoc
    : undefined;
  const preferences = isRecord(preferencesDoc?.preferences)
    ? { ...preferencesClusterLoadFallback.preferences, ...preferencesDoc.preferences } as PreferencesType
    : preferencesClusterLoadFallback.preferences;
  const quickLinksDoc = docs.get(QUICK_LINKS_POUCH_ID);
  const quickLinks = Array.isArray(quickLinksDoc?.quickLinks)
    ? quickLinksDoc.quickLinks as QuickLinkType[]
    : Array.isArray(legacy?.quickLinks)
      ? legacy.quickLinks as QuickLinkType[]
      : preferencesClusterLoadFallback.quickLinks;
  const monitorSettingsDoc = docs.get(MONITOR_SETTINGS_POUCH_ID);
  const monitorSettings = isRecord(monitorSettingsDoc?.monitorSettings)
    ? { ...preferencesClusterLoadFallback.monitorSettings, ...monitorSettingsDoc.monitorSettings } as MonitorSettingsType
    : isRecord(legacy?.monitorSettings)
      ? { ...preferencesClusterLoadFallback.monitorSettings, ...legacy.monitorSettings } as MonitorSettingsType
      : preferencesClusterLoadFallback.monitorSettings;

  return { preferences, quickLinks, monitorSettings };
}

/** Project winning saved setting documents from the controller's shared local feed. */
export function startPreferencesProjection(
  db: PouchDB.Database,
  store: SettingsStore,
  options: {
    isCurrentSession: () => boolean;
    isMusic: boolean;
    getPendingMutations?: () => readonly PreferenceMutationValues[];
    subscribe: (listener: (ids: readonly string[]) => void) => () => void;
    onError?: (error: unknown) => void;
  },
) {
  let active = true;
  let reading = false;
  let dirty = false;
  let readGeneration = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerDelay = Infinity;
  let initialized = false;
  let refreshRequestedWhileReading = false;

  const current = () => active && options.isCurrentSession();
  const apply = (saved: SavedSettings) => {
    if (!current()) return;
    const state = store.getState().undoable.present.preferences;
    const pending = options.getPendingMutations?.() ?? [];
    const merged: SavedSettings = {
      preferences: pending.reduce(
        (current, mutation) => ({ ...current, ...mutation.preferences }),
        saved.preferences,
      ),
      quickLinks: pending.reduce(
        (current, mutation) => (mutation.quickLinks ?? []).reduce(applyQuickLinkMutation, current),
        saved.quickLinks,
      ),
      monitorSettings: pending.reduce(
        (current, mutation) => ({ ...current, ...mutation.monitorSettings }),
        saved.monitorSettings,
      ),
    };

    if (!initialized || !hasSamePersistedValue(state.preferences, merged.preferences)) {
      store.dispatch(preferencesSlice.actions.initiatePreferences({
        preferences: merged.preferences,
        isMusic: options.isMusic,
      }));
    }
    if (!hasSamePersistedValue(state.quickLinks, merged.quickLinks)) {
      store.dispatch(preferencesSlice.actions.initiateQuickLinks(merged.quickLinks));
    }
    if (!hasSamePersistedValue(state.monitorSettings, merged.monitorSettings)) {
      store.dispatch(preferencesSlice.actions.initiateMonitorSettings(merged.monitorSettings));
    }
    if (!initialized) {
      initialized = true;
      store.dispatch(preferencesSlice.actions.setIsLoading(false));
      store.dispatch(preferencesSlice.actions.setIsInitialized(true));
    }
  };

  const schedule = (delay = 0) => {
    dirty = true;
    if (!current()) return;
    if (reading) {
      if (delay === 0) refreshRequestedWhileReading = true;
      return;
    }
    if (timer !== undefined) {
      if (delay >= timerDelay) return;
      clearTimeout(timer);
    }
    timerDelay = delay;
    timer = setTimeout(() => {
      timer = undefined;
      timerDelay = Infinity;
      void refresh();
    }, delay);
  };

  const refresh = async () => {
    if (!current()) return;
    if (reading) {
      dirty = true;
      return;
    }
    reading = true;
    dirty = false;
    refreshRequestedWhileReading = false;
    const generation = ++readGeneration;
    let readFailed = false;
    try {
      const saved = await readSavedSettings(db);
      if (!current() || generation !== readGeneration) return;
      apply(saved);
    } catch (error) {
      readFailed = true;
      if (!current()) return;
      options.onError?.(error);
      if (!initialized) {
        apply(preferencesClusterLoadFallback);
      }
      dirty = true;
    } finally {
      reading = false;
      if (dirty) schedule(
        refreshRequestedWhileReading ? 0 : readFailed || initialized ? 1000 : 0,
      );
    }
  };

  const unsubscribe = options.subscribe((ids) => {
    if (ids.some((id) => settingDocumentIdSet.has(id))) {
      readGeneration += 1;
      schedule();
    }
  });
  schedule();

  return () => {
    active = false;
    readGeneration += 1;
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe();
  };
}
