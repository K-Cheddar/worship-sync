import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  goOffline,
  onDisconnect,
  ref,
  set,
  type Database,
} from "firebase/database";
import { deleteApp, initializeApp } from "firebase/app";

const emulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const emulatorRequired = process.env.FIREBASE_DATABASE_EMULATOR_REQUIRED === "true";
const parts = emulatorHost?.match(/^(.+):(\d+)$/);
const runEmulatorTests = Boolean(parts);
const apps: ReturnType<typeof initializeApp>[] = [];

const connectToEmulator = (name: string): Database => {
  if (!parts) throw new Error("A Realtime Database emulator endpoint is required.");
  const projectId = process.env.GCLOUD_PROJECT ?? "demo-worshipsync";
  const app = initializeApp({
    projectId,
    databaseURL: `http://${parts[1]}:${parts[2]}?ns=${projectId}-default-rtdb`,
  }, `${name}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`);
  apps.push(app);
  const database = getDatabase(app);
  connectDatabaseEmulator(database, parts[1], Number(parts[2]));
  return database;
};

(runEmulatorTests || emulatorRequired ? describe : describe.skip)("RTDB presence generation cleanup emulator", () => {
  if (emulatorRequired) {
    it("has a configured Realtime Database emulator endpoint when required", () => {
      expect(parts).toBeDefined();
    });
  }
  if (!runEmulatorTests && emulatorRequired) return;

  afterAll(async () => {
    await Promise.all(apps.splice(0).map((app) => deleteApp(app)));
  });

  it("an old session disconnect cannot remove its replacement generation", async () => {
    const oldDatabase = connectToEmulator("presence-generation-old");
    const replacementDatabase = connectToEmulator("presence-generation-replacement");
    const scope = `presence-generation-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const oldInstanceRef = ref(oldDatabase, `churches/${scope}/data/activeInstances/instance-revision-1`);
    const replacementInstanceRef = ref(replacementDatabase, `churches/${scope}/data/activeInstances/instance-revision-2`);

    await onDisconnect(oldInstanceRef).remove();
    await set(oldInstanceRef, {
      hostId: "instance-revision-1",
      sessionKind: "display",
      deviceId: "paired-display",
      serverLastActiveAt: { ".sv": "timestamp" },
    });
    await set(replacementInstanceRef, {
      hostId: "instance-revision-2",
      sessionKind: "display",
      deviceId: "paired-display",
      serverLastActiveAt: { ".sv": "timestamp" },
    });

    goOffline(oldDatabase);
    const deadline = Date.now() + 10_000;
    let oldValue: unknown = "pending";
    let replacementValue: unknown = null;
    while (Date.now() < deadline) {
      [oldValue, replacementValue] = await Promise.all([
        get(ref(replacementDatabase, `churches/${scope}/data/activeInstances/instance-revision-1`))
          .then((snapshot) => snapshot.val()),
        get(replacementInstanceRef).then((snapshot) => snapshot.val()),
      ]);
      if (oldValue === null) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(oldValue).toBeNull();
    expect(replacementValue).toMatchObject({
      hostId: "instance-revision-2",
      deviceId: "paired-display",
    });
  });
});
