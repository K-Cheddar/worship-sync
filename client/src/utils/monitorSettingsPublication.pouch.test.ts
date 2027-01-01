import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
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
  readFreshSavedMonitorSettings,
  readSavedMonitorSettings,
} from "./monitorSettingsPublication";

const databases: PouchDB.Database[] = [];
let nextDatabase = 0;
const database = (prefix: string) => {
  const db = new PouchDB(`${prefix}-${++nextDatabase}`);
  databases.push(db);
  return db;
};

afterEach(async () => {
  for (const db of new Map(databases.splice(0).map((item) => [item.name, item])).values()) {
    await db.destroy();
  }
});

it("requires matching saved winners on local and remote PouchDB handles", async () => {
  const controllerA = database("monitor-controller-a");
  const controllerB = database("monitor-controller-b");
  const couch = database("monitor-couch-winner");
  await controllerA.put({
    _id: MONITOR_SETTINGS_POUCH_ID,
    monitorSettings: defaultMonitorSettingsValue,
    docType: "monitorSettings",
  });
  await controllerA.replicate.to(controllerB);
  await controllerA.replicate.to(couch);

  await persistPreferenceDocMutation<MonitorSettingsType>(
    controllerA,
    MONITOR_SETTINGS_POUCH_ID,
    (current) => mergeSettingsFields(current, { timerFontSize: 90 }),
    defaultMonitorSettingsValue,
  );
  await controllerA.replicate.to(controllerB);
  await controllerA.replicate.to(couch);
  const staleA = await readFreshSavedMonitorSettings(controllerA, couch, () => true);
  expect(staleA?.settings.timerFontSize).toBe(90);

  await persistPreferenceDocMutation<MonitorSettingsType>(
    controllerB,
    MONITOR_SETTINGS_POUCH_ID,
    (current) => mergeSettingsFields(current, { timerFontSize: 110 }),
    defaultMonitorSettingsValue,
  );
  await controllerB.replicate.to(couch);

  expect(await readFreshSavedMonitorSettings(controllerA, couch, () => true)).toBeUndefined();
  await controllerA.replicate.from(couch);
  const freshA = await readFreshSavedMonitorSettings(controllerA, couch, () => true);
  expect(freshA?.settings.timerFontSize).toBe(110);
  expect((await readSavedMonitorSettings(controllerA)).settings.timerFontSize).toBe(110);
});

it("persists and reads an explicit null timer selection as a field value", async () => {
  const local = database("monitor-null-timer-local");
  const remote = database("monitor-null-timer-remote");
  await local.put({
    _id: MONITOR_SETTINGS_POUCH_ID,
    monitorSettings: { ...defaultMonitorSettingsValue, timerId: "timer-1" },
    docType: "monitorSettings",
  });

  await persistPreferenceDocMutation<MonitorSettingsType>(
    local,
    MONITOR_SETTINGS_POUCH_ID,
    (current) => mergeSettingsFields(current, { timerId: null }),
    defaultMonitorSettingsValue,
  );
  await local.replicate.to(remote);

  expect((await readSavedMonitorSettings(local)).settings.timerId).toBeNull();
  expect((await readFreshSavedMonitorSettings(local, remote, () => true))?.settings.timerId)
    .toBeNull();
});

it("drops freshness when the owning session changes during the winner reads", async () => {
  const local = database("monitor-session-local");
  const remote = database("monitor-session-remote");
  await local.put({
    _id: MONITOR_SETTINGS_POUCH_ID,
    monitorSettings: defaultMonitorSettingsValue,
    docType: "monitorSettings",
  });
  await local.replicate.to(remote);
  let sessionCurrent = true;

  const fresh = await readFreshSavedMonitorSettings(local, remote, () => sessionCurrent);
  expect(fresh).toBeDefined();

  sessionCurrent = false;
  expect(await readFreshSavedMonitorSettings(local, remote, () => sessionCurrent)).toBeUndefined();
});

it("rejects a local winner that changes after the remote winner read", async () => {
  const local = database("monitor-racing-local");
  const localPeer = new PouchDB(local.name);
  databases.push(localPeer);
  const remote = database("monitor-racing-remote");
  await local.put({
    _id: MONITOR_SETTINGS_POUCH_ID,
    monitorSettings: defaultMonitorSettingsValue,
    docType: "monitorSettings",
  });
  await persistPreferenceDocMutation<MonitorSettingsType>(
    local,
    MONITOR_SETTINGS_POUCH_ID,
    (current) => mergeSettingsFields(current, { timerFontSize: 90 }),
    defaultMonitorSettingsValue,
  );
  await local.replicate.to(remote);

  const racingRemote = {
    get: async (id: string) => {
      const winner = await remote.get<Record<string, unknown>>(id);
      await persistPreferenceDocMutation<MonitorSettingsType>(
        localPeer,
        MONITOR_SETTINGS_POUCH_ID,
        (current) => mergeSettingsFields(current, { timerFontSize: 110 }),
        defaultMonitorSettingsValue,
      );
      return winner;
    },
  } as unknown as PouchDB.Database;

  expect(await readFreshSavedMonitorSettings(local, racingRemote, () => true)).toBeUndefined();
  expect((await readSavedMonitorSettings(local)).settings.timerFontSize).toBe(110);
});
