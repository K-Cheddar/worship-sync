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

function mergeLocalQuickLinks(
  base: QuickLinkType[],
  current: QuickLinkType[],
  saved: QuickLinkType[],
): QuickLinkType[] {
  const baseById = new Map(base.map((link) => [link.id, link]));
  const currentById = new Map(current.map((link) => [link.id, link]));
  const savedById = new Map(saved.map((link) => [link.id, link]));
  const merged = new Map(savedById);

  for (const [id, baseLink] of baseById) {
    const currentLink = currentById.get(id);
    if (!currentLink) {
      if (isEqual(savedById.get(id), baseLink)) merged.delete(id);
      continue;
    }
    if (isEqual(currentLink, baseLink)) continue;
    const savedLink = savedById.get(id);
    // A remote deletion wins over a stale local edit. It is never recreated by
    // projection; a new authored link has a new ID and is merged below.
    if (!savedLink) continue;
    const localFields = Object.fromEntries(
      Object.entries(currentLink).filter(([key, value]) =>
        !isEqual((baseLink as unknown as Record<string, unknown>)[key], value),
      ),
    );
    merged.set(id, { ...savedLink, ...localFields });
  }

  for (const currentLink of current) {
    if (!baseById.has(currentLink.id) && !savedById.has(currentLink.id)) {
      merged.set(currentLink.id, currentLink);
    }
  }

  const currentOrder = current.map((link) => link.id);
  const baseOrder = base.map((link) => link.id);
  const hasLocalOrder = !isEqual(currentOrder, baseOrder);
  const preferredOrder = hasLocalOrder ? currentOrder : saved.map((link) => link.id);
  const order = [...preferredOrder, ...saved.map((link) => link.id), ...current.map((link) => link.id)];
  const seen = new Set<string>();
  return order.flatMap((id) => {
    if (seen.has(id)) return [];
    seen.add(id);
    const link = merged.get(id);
    return link ? [link] : [];
  });
}

const mergeLocalFields = <T extends Record<string, unknown>>(
  base: T,
  current: T,
  saved: T,
): T => {
  const merged = { ...saved };
  for (const [key, value] of Object.entries(current)) {
    if (!isEqual(base[key], value)) merged[key as keyof T] = value as T[keyof T];
  }
  return merged;
};

/** Project winning saved setting documents from the controller's shared local feed. */
export function startPreferencesProjection(
  db: PouchDB.Database,
  store: SettingsStore,
  options: {
    isCurrentSession: () => boolean;
    isMusic: boolean;
    subscribe: (listener: (ids: readonly string[]) => void) => () => void;
    onError?: (error: unknown) => void;
  },
) {
  const initialState = store.getState().undoable.present.preferences;
  const initialBaseline: SavedSettings = {
    preferences: initialState.preferences,
    quickLinks: initialState.quickLinks,
    monitorSettings: initialState.monitorSettings,
  };
  let applied: SavedSettings | undefined;
  let active = true;
  let reading = false;
  let dirty = false;
  let readGeneration = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let initialized = false;

  const current = () => active && options.isCurrentSession();
  const apply = (saved: SavedSettings) => {
    if (!current()) return;
    const state = store.getState().undoable.present.preferences;
    const base = applied ?? initialBaseline;
    const merged: SavedSettings = {
      preferences: mergeLocalFields(
        base.preferences as unknown as Record<string, unknown>,
        state.preferences as unknown as Record<string, unknown>,
        saved.preferences as unknown as Record<string, unknown>,
      ) as PreferencesType,
      quickLinks: mergeLocalQuickLinks(base.quickLinks, state.quickLinks, saved.quickLinks),
      monitorSettings: mergeLocalFields(
        base.monitorSettings as unknown as Record<string, unknown>,
        state.monitorSettings as unknown as Record<string, unknown>,
        saved.monitorSettings as unknown as Record<string, unknown>,
      ) as MonitorSettingsType,
    };

    if (!isEqual(state.preferences, merged.preferences)) {
      store.dispatch(preferencesSlice.actions.initiatePreferences({
        preferences: merged.preferences,
        isMusic: options.isMusic,
      }));
    }
    if (!isEqual(state.quickLinks, merged.quickLinks)) {
      store.dispatch(preferencesSlice.actions.initiateQuickLinks(merged.quickLinks));
    }
    if (!isEqual(state.monitorSettings, merged.monitorSettings)) {
      store.dispatch(preferencesSlice.actions.initiateMonitorSettings(merged.monitorSettings));
    }
    if (!initialized) {
      initialized = true;
      store.dispatch(preferencesSlice.actions.setIsLoading(false));
      store.dispatch(preferencesSlice.actions.setIsInitialized(true));
    }
    applied = saved;
  };

  const schedule = (delay = 0) => {
    dirty = true;
    if (!current() || reading || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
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
    const generation = ++readGeneration;
    try {
      const saved = await readSavedSettings(db);
      if (!current() || generation !== readGeneration) return;
      apply(saved);
    } catch (error) {
      if (!current()) return;
      options.onError?.(error);
      if (!initialized) {
        apply(preferencesClusterLoadFallback);
      }
      dirty = true;
    } finally {
      reading = false;
      if (dirty) schedule(initialized ? 1000 : 0);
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
