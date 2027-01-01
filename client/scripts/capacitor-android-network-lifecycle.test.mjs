import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  acquireProxyLock,
  createAndroidNetworkSupervisor,
  parseEmulatorSerials,
} from "./capacitor-android-network.mjs";

const quietLogger = { log() {}, warn() {}, error() {} };
const isolatedStatePath = (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-state-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "network.json");
};

test("waits for the local API before emulator discovery or proxy startup", async (t) => {
  const events = [];
  let apiReady = false;
  const supervisor = createAndroidNetworkSupervisor({
    checkBackend: async () => {
      events.push("api-check");
      if (!apiReady) throw new Error("not ready");
      return true;
    },
    resolveAdb: () => "adb",
    getEmulators: () => { events.push("emulators"); return ["emulator-5554"]; },
    acquireLock: () => { events.push("lock"); return () => events.push("unlock"); },
    startProxy: async () => { events.push("listen"); return {}; },
    statePath: isolatedStatePath(t),
    readPreviousProxy: async () => { events.push("read-proxy"); return ""; },
    configure: async () => events.push("configure"),
    restore: async () => [],
    logger: quietLogger,
  });

  await supervisor.tick();
  assert.deepEqual(events, ["api-check"]);
  apiReady = true;
  await supervisor.tick();
  assert.deepEqual(events, ["api-check", "api-check", "emulators", "lock", "listen", "read-proxy", "configure"]);
  await supervisor.shutdown();
});

test("detects only authorized Android emulator serials", () => {
  assert.deepEqual(parseEmulatorSerials([
    "List of devices attached",
    "emulator-5554 device product:sdk_gphone64_x86_64",
    "emulator-5556 unauthorized transport_id:2",
    "R58N12345 device product:phone model:Pixel_8",
    "emulator-5558 offline",
    "127.0.0.1:5555 device",
  ].join("\n")), ["emulator-5554"]);
});

test("starts proxy for an emulator launched after development starts and stays idle before then", async (t) => {
  let proxyStarts = 0;
  let configureCount = 0;
  let serials = [];
  const warnings = [];
  const supervisor = createAndroidNetworkSupervisor({
    checkBackend: async () => true,
    resolveAdb: () => "adb",
    getEmulators: () => serials,
    acquireLock: () => () => {},
    startProxy: async () => { proxyStarts += 1; return {}; },
    statePath: isolatedStatePath(t),
    readPreviousProxy: async () => "",
    configure: async () => { configureCount += 1; },
    restore: async () => [],
    logger: { ...quietLogger, warn: (message) => warnings.push(message) },
  });

  await supervisor.tick();
  await supervisor.tick();
  assert.equal(proxyStarts, 0);
  assert.deepEqual(warnings, []);
  serials = ["emulator-5554"];
  await supervisor.tick();
  await supervisor.tick();
  assert.equal(proxyStarts, 1);
  assert.equal(configureCount, 1);
  await supervisor.shutdown();
});

test("restores the captured proxy after an emulator disconnects and reconnects without duplicate setup", async (t) => {
  const events = [];
  let connected = true;
  const supervisor = createAndroidNetworkSupervisor({
    checkBackend: async () => true,
    resolveAdb: () => "adb",
    getEmulators: () => connected ? ["emulator-5554"] : [],
    acquireLock: () => () => events.push("unlock"),
    startProxy: async () => { events.push("listen"); return {}; },
    statePath: isolatedStatePath(t),
    readPreviousProxy: async () => { events.push("read-original"); return "proxy.example:8080"; },
    configure: async (_adb, serial) => events.push(`configure:${serial}`),
    restore: async ({ serial, previousProxy }) => {
      events.push(`restore:${serial}:${previousProxy}`);
      return [];
    },
    logger: quietLogger,
  });

  await supervisor.tick();
  await supervisor.tick();
  assert.equal(events.filter((event) => event === "configure:emulator-5554").length, 1);

  connected = false;
  await supervisor.tick();
  connected = true;
  await supervisor.tick();
  assert.equal(events.filter((event) => event === "read-original").length, 1);
  assert.equal(events.filter((event) => event === "configure:emulator-5554").length, 2);

  await supervisor.shutdown();
  assert.equal(events.filter((event) => event === "restore:emulator-5554:proxy.example:8080").length, 1);
});

test("restores a lost reverse mapping after an emulator restart even when ADB does not report a disconnect", async (t) => {
  let reverseMappingPresent = true;
  let configureCount = 0;
  const supervisor = createAndroidNetworkSupervisor({
    checkBackend: async () => true,
    resolveAdb: () => "adb",
    getEmulators: () => ["emulator-5554"],
    verifyConnection: async () => reverseMappingPresent,
    acquireLock: () => () => {},
    startProxy: async () => ({}),
    statePath: isolatedStatePath(t),
    readPreviousProxy: async () => "",
    configure: async () => {
      configureCount += 1;
      reverseMappingPresent = true;
    },
    restore: async () => [],
    logger: quietLogger,
  });

  await supervisor.tick();
  reverseMappingPresent = false;
  await supervisor.tick();
  await supervisor.tick();
  assert.equal(configureCount, 2);
  await supervisor.shutdown();
});

test("prevents duplicate proxy managers from owning the listener lock", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-lock-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lockPath = path.join(directory, "proxy.lock");

  const releaseFirst = acquireProxyLock(lockPath);
  assert.throws(() => acquireProxyLock(lockPath), /already managed/);
  releaseFirst();
  const releaseSecond = acquireProxyLock(lockPath);
  releaseSecond();
  assert.equal(fs.existsSync(lockPath), false);
});

test("shutdown restores all touched emulator settings, clears recovery state, and releases proxy resources", async (t) => {
  const events = [];
  const statePath = isolatedStatePath(t);
  const supervisor = createAndroidNetworkSupervisor({
    checkBackend: async () => true,
    resolveAdb: () => "adb",
    getEmulators: () => ["emulator-5554", "emulator-5556"],
    acquireLock: () => () => events.push("unlock"),
    startProxy: async () => ({ listening: false }),
    statePath,
    readPreviousProxy: async (_adb, serial) => `${serial}:previous`,
    configure: async (_adb, serial) => events.push(`configure:${serial}`),
    restore: async ({ serial, previousProxy }) => {
      events.push(`restore:${serial}:${previousProxy}`);
      return [];
    },
    logger: quietLogger,
  });

  await supervisor.tick();
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.deepEqual(saved.devices.map(({ serial }) => serial), ["emulator-5554", "emulator-5556"]);
  await supervisor.shutdown();
  assert.deepEqual(events.slice(-3), [
    "restore:emulator-5554:emulator-5554:previous",
    "restore:emulator-5556:emulator-5556:previous",
    "unlock",
  ]);
  assert.equal(fs.existsSync(statePath), false);
});
