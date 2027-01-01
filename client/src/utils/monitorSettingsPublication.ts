import isEqual from "lodash/isEqual";
import type PouchDB from "pouchdb-browser";
import { get, ref, runTransaction, type Database } from "firebase/database";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  type MonitorSettingsType,
} from "../types";
import { isLegacyPreferencesDoc } from "./dbUtils";
import { defaultMonitorSettingsValue } from "./persistPreferenceMutation";
import { getChurchDataPath } from "./firebasePaths";

const PUBLICATION_SEQUENCE = "__worshipSyncPublicationSequence";
const PUBLISHED_SEQUENCE = "__worshipSyncPublishedSequence";
const PUBLISHED_POUCH_REVISION = "__worshipSyncPouchRevision";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sequenceNumber = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

const isNotFound = (error: unknown) => {
  const value = error as { status?: number | string; name?: string };
  return value?.status === 404 || value?.status === "404" || value?.name === "not_found";
};

export type SavedMonitorSettings = {
  settings: MonitorSettingsType;
  documentId?: string;
  revision?: string;
};

async function getOptionalDocument(
  database: PouchDB.Database,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    return await database.get<Record<string, unknown>>(id);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** Read the winning PouchDB document, including the supported legacy shape. */
export async function readSavedMonitorSettings(
  database: PouchDB.Database,
): Promise<SavedMonitorSettings> {
  const split = await getOptionalDocument(database, MONITOR_SETTINGS_POUCH_ID);
  if (isRecord(split?.monitorSettings)) {
    return {
      settings: { ...defaultMonitorSettingsValue, ...split.monitorSettings } as MonitorSettingsType,
      documentId: MONITOR_SETTINGS_POUCH_ID,
      revision: typeof split._rev === "string" ? split._rev : undefined,
    };
  }

  const legacy = await getOptionalDocument(database, PREFERENCES_POUCH_ID);
  const legacySettings = legacy && isLegacyPreferencesDoc(legacy) && isRecord(legacy.monitorSettings)
    ? legacy.monitorSettings
    : undefined;
  return {
    settings: { ...defaultMonitorSettingsValue, ...(legacySettings ?? {}) } as MonitorSettingsType,
    ...(legacySettings && typeof legacy?._rev === "string"
      ? { documentId: PREFERENCES_POUCH_ID, revision: legacy._rev }
      : {}),
  };
}

const sameSavedSettings = (left: SavedMonitorSettings, right: SavedMonitorSettings) =>
  left.documentId === right.documentId &&
  left.revision === right.revision &&
  isEqual(left.settings, right.settings);

/**
 * A local winner alone cannot prove currency while another controller's pull
 * is still arriving. Require the same winning document on both Pouch handles
 * and re-read local after the remote read to detect a concurrent local write.
 */
export async function readFreshSavedMonitorSettings(
  local: PouchDB.Database,
  remote: PouchDB.Database,
  isCurrent: () => boolean,
): Promise<SavedMonitorSettings | undefined> {
  const localBefore = await readSavedMonitorSettings(local);
  const remoteWinner = await readSavedMonitorSettings(remote);
  const localAfter = await readSavedMonitorSettings(local);
  if (!isCurrent() || !sameSavedSettings(localBefore, localAfter) ||
      !sameSavedSettings(localAfter, remoteWinner)) return;
  return remoteWinner;
}

/** Allocate an RTDB order ticket before the matching local PouchDB commit. */
export async function allocateMonitorSettingsPublicationSequence(
  firebase: Database,
  churchId: string,
  isCurrent: () => boolean,
): Promise<number | undefined> {
  const result = await runTransaction(
    ref(firebase, getChurchDataPath(churchId, "monitorSettings")),
    (current: unknown) => {
      if (!isCurrent()) return undefined;
      if (current !== null && current !== undefined && !isRecord(current)) return undefined;
      const state = isRecord(current) ? current : {};
      const next = Math.max(
        sequenceNumber(state[PUBLICATION_SEQUENCE]),
        sequenceNumber(state[PUBLISHED_SEQUENCE]),
      ) + 1;
      return Number.isSafeInteger(next) ? { ...state, [PUBLICATION_SEQUENCE]: next } : undefined;
    },
  );
  if (!result.committed || !isCurrent()) return;
  const sequence = (result.snapshot.val() as Record<string, unknown> | null)?.[PUBLICATION_SEQUENCE];
  return typeof sequence === "number" && Number.isSafeInteger(sequence) && sequence > 0
    ? sequence
    : undefined;
}

const valuesMatch = (
  state: Record<string, unknown>,
  patch: Partial<MonitorSettingsType>,
) => Object.entries(patch).every(([key, value]) =>
  key === "timerId" && value === null
    ? state[key] === undefined || state[key] === null
    : isEqual(state[key], value),
);

export type MonitorSettingsPublicationResult =
  | "published"
  | "already-synchronized"
  | "superseded"
  | "obsolete"
  | "not-committed";

/**
 * Commit a field patch against the latest RTDB object. The transaction keeps
 * unrelated fields and rejects a ticket if another controller reserved a
 * newer PouchDB save after this attempt began.
 */
export async function publishMonitorSettingsIfCurrent(
  firebase: Database,
  churchId: string,
  sequence: number,
  saved: SavedMonitorSettings,
  patch: Partial<MonitorSettingsType>,
  isCurrent: () => boolean,
): Promise<MonitorSettingsPublicationResult> {
  const path = getChurchDataPath(churchId, "monitorSettings");
  const currentSnapshot = await get(ref(firebase, path));
  if (!isCurrent()) return "obsolete";
  const currentValue = currentSnapshot.val();
  if (currentValue !== null && currentValue !== undefined && !isRecord(currentValue)) {
    return "not-committed";
  }
  const currentState = isRecord(currentValue) ? currentValue : {};
  if (valuesMatch(currentState, patch) &&
      currentState[PUBLISHED_POUCH_REVISION] === (saved.revision ?? null)) {
    return "already-synchronized";
  }

  let superseded = false;
  let firstTransactionUpdate = true;
  const result = await runTransaction(ref(firebase, path), (current: unknown) => {
    // RTDB may invoke a transaction updater with its local cache (null) before
    // reconciling that value with the server. Seed only that first null call
    // from the preflight read; RTDB will retry against any newer server value.
    const initialCall = firstTransactionUpdate;
    firstTransactionUpdate = false;
    const transactionValue = initialCall && current === null && currentValue !== null
      ? currentValue
      : current;
    if (!isCurrent()) return undefined;
    if (transactionValue !== null && transactionValue !== undefined && !isRecord(transactionValue)) {
      return undefined;
    }
    const state = isRecord(transactionValue) ? transactionValue : {};
    if (sequenceNumber(state[PUBLICATION_SEQUENCE]) !== sequence ||
        sequence <= sequenceNumber(state[PUBLISHED_SEQUENCE])) {
      superseded = true;
      return undefined;
    }
    return {
      ...state,
      ...patch,
      [PUBLISHED_SEQUENCE]: sequence,
      [PUBLISHED_POUCH_REVISION]: saved.revision ?? null,
    };
  });
  if (result.committed && isCurrent()) return "published";
  if (!isCurrent()) return "obsolete";
  return superseded ? "superseded" : "not-committed";
}
