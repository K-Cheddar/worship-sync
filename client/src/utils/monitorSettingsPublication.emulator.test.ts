import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { deleteApp, initializeApp } from "firebase/app";
import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  ref,
  set,
  type Database,
} from "firebase/database";
import {
  MONITOR_SETTINGS_POUCH_ID,
  type MonitorSettingsType,
} from "../types";
import {
  defaultMonitorSettingsValue,
  mergeSettingsFields,
  persistPreferenceDocMutation,
} from "./persistPreferenceMutation";
import {
  allocateMonitorSettingsPublicationSequence,
  publishMonitorSettingsIfCurrent,
  readFreshSavedMonitorSettings,
} from "./monitorSettingsPublication";
import { getChurchDataPath } from "./firebasePaths";

const emulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const emulatorRequired = process.env.FIREBASE_DATABASE_EMULATOR_REQUIRED === "true";
const databases: PouchDB.Database[] = [];
let firebaseApp: ReturnType<typeof initializeApp> | undefined;
let firebase: Database | undefined;
let nextDatabase = 0;

const database = (prefix: string) => {
  const db = new PouchDB(`${prefix}-${++nextDatabase}`);
  databases.push(db);
  return db;
};

const parts = emulatorHost?.match(/^(.+):(\d+)$/);

const runEmulatorTests = Boolean(parts);

const connectToEmulator = () => {
  if (!parts) return;
  const projectId = process.env.GCLOUD_PROJECT ?? "demo-worshipsync";
  firebaseApp = initializeApp({
    projectId,
    databaseURL: `http://${parts[1]}:${parts[2]}?ns=${projectId}-default-rtdb`,
  }, projectId);
  firebase = getDatabase(firebaseApp);
  connectDatabaseEmulator(firebase, parts[1], Number(parts[2]));
};

(runEmulatorTests || emulatorRequired ? describe : describe.skip)("monitor settings publication against the RTDB emulator", () => {
  if (emulatorRequired) {
    it("has a configured Realtime Database emulator endpoint when required", () => {
      expect(parts).toBeDefined();
    });
  }
  // Keep the integration cases registered as skipped in ordinary Jest runs;
  // only the explicitly required job should fail with the missing-endpoint
  // sentinel instead of silently skipping them.
  if (!runEmulatorTests && emulatorRequired) return;

  beforeAll(connectToEmulator);

  afterAll(async () => {
    await Promise.all(databases.splice(0).map((db) => db.destroy()));
    if (firebaseApp) await deleteApp(firebaseApp);
  });

  it("rejects a controller's stale ticket after a newer Pouch winner publishes", async () => {
    const rtdb = firebase!;
    const churchId = `monitor-emulator-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const monitorRef = ref(rtdb, getChurchDataPath(churchId, "monitorSettings"));
    await set(monitorRef, { showClock: false, unrelatedDisplayField: { keep: true } });

    const controllerA = database("monitor-emulator-controller-a");
    const controllerB = database("monitor-emulator-controller-b");
    const couch = database("monitor-emulator-couch");
    await controllerA.put({
      _id: MONITOR_SETTINGS_POUCH_ID,
      monitorSettings: defaultMonitorSettingsValue,
      docType: "monitorSettings",
    });
    await controllerA.replicate.to(controllerB);
    await controllerA.replicate.to(couch);
    const isCurrent = () => true;

    const sequenceA = await allocateMonitorSettingsPublicationSequence(rtdb, churchId, isCurrent);
    expect(sequenceA).toBeDefined();
    await persistPreferenceDocMutation<MonitorSettingsType>(
      controllerA,
      MONITOR_SETTINGS_POUCH_ID,
      (current) => mergeSettingsFields(current, { timerFontSize: 90 }),
      defaultMonitorSettingsValue,
    );
    await controllerA.replicate.to(controllerB);
    await controllerA.replicate.to(couch);
    const savedA = await readFreshSavedMonitorSettings(controllerA, couch, isCurrent);
    expect(savedA?.settings.timerFontSize).toBe(90);

    // This independent controller reserves its later RTDB ticket before the
    // PouchDB save, then commits a newer authoritative saved value.
    const sequenceB = await allocateMonitorSettingsPublicationSequence(rtdb, churchId, isCurrent);
    expect(sequenceB!).toBeGreaterThan(sequenceA!);
    await persistPreferenceDocMutation<MonitorSettingsType>(
      controllerB,
      MONITOR_SETTINGS_POUCH_ID,
      (current) => mergeSettingsFields(current, { timerFontSize: 110 }),
      defaultMonitorSettingsValue,
    );
    await controllerB.replicate.to(couch);
    const savedB = await readFreshSavedMonitorSettings(controllerB, couch, isCurrent);
    expect(savedB?.settings.timerFontSize).toBe(110);

    expect(await publishMonitorSettingsIfCurrent(
      rtdb,
      churchId,
      sequenceB!,
      savedB!,
      { timerFontSize: 110 },
      isCurrent,
    )).toBe("published");

    // A's winner read was current before B's write. The actual RTDB commit
    // still rejects A after B advances the shared transaction ticket.
    expect(await publishMonitorSettingsIfCurrent(
      rtdb,
      churchId,
      sequenceA!,
      savedA!,
      { timerFontSize: 90 },
      isCurrent,
    )).toBe("superseded");

    await expect(get(monitorRef)).resolves.toMatchObject({
      val: expect.any(Function),
    });
    const firebaseValue = (await get(monitorRef)).val() as Record<string, unknown>;
    expect(firebaseValue.timerFontSize).toBe(110);
    expect(firebaseValue.showClock).toBe(false);
    expect(firebaseValue.unrelatedDisplayField).toEqual({ keep: true });

    // A new Pouch revision with a nullable field is published as a meaningful
    // change even though RTDB represents the null child as a missing key.
    await persistPreferenceDocMutation<MonitorSettingsType>(
      controllerB,
      MONITOR_SETTINGS_POUCH_ID,
      (current) => mergeSettingsFields(current, { timerId: "timer-before-null" }),
      defaultMonitorSettingsValue,
    );
    await controllerB.replicate.to(couch);
    const sequenceNull = await allocateMonitorSettingsPublicationSequence(rtdb, churchId, isCurrent);
    await persistPreferenceDocMutation<MonitorSettingsType>(
      controllerB,
      MONITOR_SETTINGS_POUCH_ID,
      (current) => mergeSettingsFields(current, { timerId: null }),
      defaultMonitorSettingsValue,
    );
    await controllerB.replicate.to(couch);
    const savedNull = await readFreshSavedMonitorSettings(controllerB, couch, isCurrent);
    expect(savedNull?.settings.timerId).toBeNull();
    expect(savedNull?.revision).not.toBe(savedB?.revision);
    expect(await publishMonitorSettingsIfCurrent(
      rtdb,
      churchId,
      sequenceNull!,
      savedNull!,
      { timerId: null },
      isCurrent,
    )).toBe("published");
    const afterNullPublication = (await get(monitorRef)).val() as Record<string, unknown>;
    // RTDB removes null-valued children; the subscriber projects the missing
    // nullable timer key back to explicit null in Redux.
    expect(afterNullPublication.timerId ?? null).toBeNull();
    expect(await publishMonitorSettingsIfCurrent(
      rtdb,
      churchId,
      sequenceNull!,
      savedNull!,
      { timerId: null },
      isCurrent,
    )).toBe("already-synchronized");
  });

  it("commits independent controller fields without replacing the other Firebase fields", async () => {
    const rtdb = firebase!;
    const churchId = `monitor-emulator-independent-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const monitorRef = ref(rtdb, getChurchDataPath(churchId, "monitorSettings"));
    await set(monitorRef, { showClock: false, unrelatedDisplayField: { keep: true } });

    const controllerA = database("monitor-emulator-independent-a");
    const controllerB = database("monitor-emulator-independent-b");
    const couch = database("monitor-emulator-independent-couch");
    await controllerA.put({
      _id: MONITOR_SETTINGS_POUCH_ID,
      monitorSettings: defaultMonitorSettingsValue,
      docType: "monitorSettings",
    });
    await controllerA.replicate.to(controllerB);
    await controllerA.replicate.to(couch);

    const isCurrent = () => true;
    const sequenceA = await allocateMonitorSettingsPublicationSequence(rtdb, churchId, isCurrent);
    await persistPreferenceDocMutation<MonitorSettingsType>(
      controllerA,
      MONITOR_SETTINGS_POUCH_ID,
      (current) => mergeSettingsFields(current, { timerFontSize: 90 }),
      defaultMonitorSettingsValue,
    );
    await controllerA.replicate.to(controllerB);
    await controllerA.replicate.to(couch);
    const savedA = await readFreshSavedMonitorSettings(controllerA, couch, isCurrent);
    expect(savedA?.settings.timerFontSize).toBe(90);
    expect(await publishMonitorSettingsIfCurrent(
      rtdb,
      churchId,
      sequenceA!,
      savedA!,
      { timerFontSize: 90 },
      isCurrent,
    )).toBe("published");

    const sequenceB = await allocateMonitorSettingsPublicationSequence(rtdb, churchId, isCurrent);
    await persistPreferenceDocMutation<MonitorSettingsType>(
      controllerB,
      MONITOR_SETTINGS_POUCH_ID,
      (current) => mergeSettingsFields(current, { clockFontSize: 55 }),
      defaultMonitorSettingsValue,
    );
    await controllerB.replicate.to(couch);
    await controllerA.replicate.from(couch);
    const savedB = await readFreshSavedMonitorSettings(controllerB, couch, isCurrent);
    expect(savedB?.settings).toMatchObject({ timerFontSize: 90, clockFontSize: 55 });
    expect(await publishMonitorSettingsIfCurrent(
      rtdb,
      churchId,
      sequenceB!,
      savedB!,
      { clockFontSize: 55 },
      isCurrent,
    )).toBe("published");

    const finalValue = (await get(monitorRef)).val() as Record<string, unknown>;
    expect(finalValue).toMatchObject({
      timerFontSize: 90,
      clockFontSize: 55,
      showClock: false,
      unrelatedDisplayField: { keep: true },
      __worshipSyncPublicationSequence: sequenceB,
      __worshipSyncPublishedSequence: sequenceB,
      __worshipSyncPouchRevision: savedB?.revision,
    });
  });
});
