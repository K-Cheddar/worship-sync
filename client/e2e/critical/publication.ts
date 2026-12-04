import PouchDB from "pouchdb-browser";
import { signInWithCustomToken } from "firebase/auth";
import { get, ref, remove, set } from "firebase/database";
import { getSharedDataAuth, getSharedDataDatabase } from "../../src/firebase/apps";
import {
  MONITOR_SETTINGS_POUCH_ID,
  type MonitorSettingsType,
} from "../../src/types";
import {
  allocateMonitorSettingsPublicationSequence,
  publishMonitorSettingsIfCurrent,
  readFreshSavedMonitorSettings,
  readSavedMonitorSettings as readSavedMonitorSettingsDocument,
  type SavedMonitorSettings,
} from "../../src/utils/monitorSettingsPublication";
import {
  defaultMonitorSettingsValue,
  mergeSettingsFields,
  persistPreferenceDocMutation,
} from "../../src/utils/persistPreferenceMutation";
import { getChurchDataPath } from "../../src/utils/firebasePaths";
import { getDefaultControllerProfiles } from "../../src/utils/controllerProfiles";
import { getDefaultDisplayOutputs } from "../../src/utils/displayOutputs";

type CriticalPublicationConfig = { churchId: string; databaseName: string };
type CriticalPublication = {
  reset: () => Promise<void>;
  pull: () => Promise<void>;
  prepare: () => Promise<SavedMonitorSettings | undefined>;
  reserve: () => Promise<number | undefined>;
  change: (value: number) => Promise<SavedMonitorSettings | undefined>;
  publish: (sequence: number, saved: SavedMonitorSettings, value: number) => Promise<string>;
  readRTDB: () => Promise<Record<string, unknown> | null>;
  readSavedSettings: () => Promise<Record<string, unknown>>;
  readDisplayOutputs: () => Promise<Record<string, Record<string, unknown>> | null>;
  readPresentation: () => Promise<Record<string, unknown> | null>;
  clearRTDB: () => Promise<void>;
  resetBaseline: () => Promise<void>;
};

declare global {
  interface Window {
    __criticalPublicationConfig?: CriticalPublicationConfig;
    __criticalPublication?: CriticalPublication;
  }
}

const main = document.getElementById("critical-publication");
const mark = (state: "ready" | "error", label: string) => {
  if (main) main.textContent = label;
  document.body.dataset[state] = "true";
};

async function initialize() {
  const config = window.__criticalPublicationConfig;
  if (!main || !config?.churchId || !config.databaseName || !["127.0.0.1", "localhost", "::1"].includes(location.hostname)) {
    throw new Error("Publication fixture configuration is invalid.");
  }
  const tokenResponse = await fetch("/api/auth/shared-data-token", { credentials: "include" });
  const tokenBody = await tokenResponse.json();
  if (!tokenResponse.ok || tokenBody?.success !== true || typeof tokenBody.token !== "string") {
    throw new Error("The local shared-data token endpoint did not authenticate.");
  }
  await signInWithCustomToken(getSharedDataAuth(), tokenBody.token);

  const local = new PouchDB(`worship-sync-${config.databaseName}`);
  const remote = new PouchDB(`${import.meta.env.VITE_COUCHDB_HOST}/worship-sync-${config.databaseName}`);
  const firebase = getSharedDataDatabase();
  const path = getChurchDataPath(config.churchId, "monitorSettings");
  const current = () => true;

  window.__criticalPublication = {
    async reset() {
      await set(ref(firebase, path), { showClock: false, timerFontSize: 72, unrelatedDisplayField: { keep: true } });
    },
    async pull() {
      await local.replicate.from(remote);
    },
    async prepare() {
      await persistPreferenceDocMutation<MonitorSettingsType>(
        local,
        MONITOR_SETTINGS_POUCH_ID,
        (value) => mergeSettingsFields(value, { timerFontSize: 72 }),
        defaultMonitorSettingsValue,
      );
      await local.replicate.to(remote);
      return readFreshSavedMonitorSettings(local, remote, current);
    },
    async reserve() {
      return allocateMonitorSettingsPublicationSequence(firebase, config.churchId, current);
    },
    async change(value) {
      await persistPreferenceDocMutation<MonitorSettingsType>(
        local,
        MONITOR_SETTINGS_POUCH_ID,
        (currentSettings) => mergeSettingsFields(currentSettings, { timerFontSize: value }),
        defaultMonitorSettingsValue,
      );
      await local.replicate.to(remote);
      return readFreshSavedMonitorSettings(local, remote, current);
    },
    async publish(sequence, saved, value) {
      return publishMonitorSettingsIfCurrent(
        firebase,
        config.churchId,
        sequence,
        saved,
        { timerFontSize: value },
        current,
      );
    },
    async readRTDB() {
      return (await get(ref(firebase, path))).val() as Record<string, unknown> | null;
    },
    async readSavedSettings() {
      return (await readSavedMonitorSettingsDocument(remote)).settings as Record<string, unknown>;
    },
    async readDisplayOutputs() {
      return (await get(ref(firebase, getChurchDataPath(config.churchId, "displayOutputs")))).val() as Record<string, Record<string, unknown>> | null;
    },
    async readPresentation() {
      return (await get(ref(firebase, getChurchDataPath(config.churchId, "presentation")))).val() as Record<string, unknown> | null;
    },
    async clearRTDB() {
      await remove(ref(firebase, path));
    },
    async resetBaseline() {
      const outputs = getDefaultDisplayOutputs().map((output) => output.id === "monitor"
        ? { ...output, settings: { showClock: false, showTimer: false, timerFontSize: 72 } }
        : output);
      await set(ref(firebase, getChurchDataPath(config.churchId, "displayOutputs")),
        Object.fromEntries(outputs.map((output) => [output.id, output])));
      await set(ref(firebase, getChurchDataPath(config.churchId, "controllerProfiles")),
        Object.fromEntries(getDefaultControllerProfiles().map((profile) => [profile.id, profile])));
      await set(ref(firebase, path), {
        showClock: false,
        showTimer: false,
        timerFontSize: 72,
        unrelatedDisplayField: { keep: true },
        __worshipSyncPublicationSequence: 0,
        __worshipSyncPublishedSequence: 0,
      });
      await remove(ref(firebase, getChurchDataPath(config.churchId, "presentation")));
      await remove(ref(firebase, getChurchDataPath(config.churchId, "activeInstances")));
    },
  };
  mark("ready", "Isolated publication fixture ready.");
}

void initialize().catch((error) => {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "Error";
  mark("error", `Publication fixture setup failed (${name}).`);
});
