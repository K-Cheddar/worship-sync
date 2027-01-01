import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  getAllowedExternalHosts,
  isAllowedExternalHost,
  resolvePublicAddress,
} from "./capacitor-android-network-security.mjs";

const PORT = 8888;
const TARGET_HOST = "local.worshipsync.net";
const TARGET_PORT = 5000;
const CLIENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(CLIENT_DIR, ".env.local"), override: false });
dotenv.config({ path: path.join(CLIENT_DIR, ".env"), override: false });
const STATE_PATH = path.join(os.tmpdir(), "worshipsync-capacitor-android-network.json");
const LOCK_PATH = `${STATE_PATH}.lock`;
const POLL_INTERVAL_MS = 2000;

const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? "" : process.argv[index + 1] || "";
};

const findAdb = () => {
  const explicit = argument("--adb") || process.env.ADB_PATH;
  const candidates = [
    explicit,
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, "platform-tools", "adb.exe"),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", "adb.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe"),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, "AppData", "Local", "Android", "Sdk", "platform-tools", "adb.exe"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  try {
    const lookup = process.platform === "win32" ? "where.exe" : "which";
    return execFileSync(lookup, ["adb"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
  } catch {
    throw new Error("ADB was not found. Pass --adb <path> or set ANDROID_HOME / ADB_PATH.");
  }
};

const runAdb = (adb, serial, args) => {
  const fullArgs = serial ? ["-s", serial, ...args] : args;
  return execFileSync(adb, fullArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
};

const normalizeProxy = (value) => value === "null" || value === ":0" ? "" : value;

const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

export const acquireProxyLock = (lockPath = LOCK_PATH) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, String(process.pid));
      return () => {
        try { fs.closeSync(fd); } catch { /* already closed */ }
        try {
          if (fs.readFileSync(lockPath, "utf8") === String(process.pid)) fs.rmSync(lockPath, { force: true });
        } catch { /* lock was already removed */ }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let ownerPid;
      try { ownerPid = Number(fs.readFileSync(lockPath, "utf8")); } catch { ownerPid = 0; }
      if (isProcessAlive(ownerPid)) {
        throw new Error(`Android proxy is already managed by process ${ownerPid}. Stop that development or proxy process first.`);
      }
      try {
        if (Number(fs.readFileSync(lockPath, "utf8")) === ownerPid) fs.rmSync(lockPath, { force: true });
      } catch { /* another process recovered the stale lock */ }
    }
  }
  throw new Error("Could not acquire the Android proxy lock. Retry after checking for another proxy process.");
};

const listDevices = (adb) => {
  const output = execFileSync(adb, ["devices", "-l"], { encoding: "utf8" });
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("*"))
    .map((line) => line.split(/\s+/))
    .filter((parts) => parts[1] === "device")
    .map(([serial]) => serial);
};

export const parseEmulatorSerials = (output) => output
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.trim().split(/\s+/))
  .filter(([serial, state]) => /^emulator-\d+$/.test(serial || "") && state === "device")
  .map(([serial]) => serial);

const listEmulators = (adb) => parseEmulatorSerials(execFileSync(adb, ["devices", "-l"], { encoding: "utf8" }));

const chooseDevice = (adb, requestedSerial = "") => {
  const devices = listDevices(adb);
  if (requestedSerial) {
    if (!devices.includes(requestedSerial)) {
      throw new Error(`ADB device ${requestedSerial} is not connected and authorized.`);
    }
    return requestedSerial;
  }
  if (devices.length === 0) throw new Error("No connected and authorized Android device was found.");
  if (devices.length > 1) {
    throw new Error(`More than one Android device is connected (${devices.join(", ")}); pass --serial <id>.`);
  }
  return devices[0];
};

const checkLocalBackend = async () => {
  const localRootCa = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "mkcert", "rootCA.pem")
    : "";
  const ca = localRootCa && fs.existsSync(localRootCa)
    ? fs.readFileSync(localRootCa)
    : undefined;
  await new Promise((resolve, reject) => {
    const request = https.get(
      `https://${TARGET_HOST}:${TARGET_PORT}/api/version`,
      { ca, timeout: 5000 },
      (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) resolve();
        else reject(new Error(`Local API returned HTTP ${response.statusCode || "unknown"}.`));
      },
    );
    request.on("timeout", () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
  }).catch((error) => {
    const detail = error?.code === "SELF_SIGNED_CERT_IN_CHAIN" || error?.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
      ? "TLS validation failed. Confirm the existing mkcert root CA is trusted by Node and the emulator."
      : `Local backend check failed (${error?.message || error}).`;
    throw new Error(detail);
  });
  return Boolean(ca);
};

const restoreNetwork = ({ adb, serial, previousProxy }) => {
  const errors = [];
  try {
    runAdb(adb, serial, ["reverse", "--remove", `tcp:${PORT}`]);
  } catch (error) {
    errors.push(`Could not remove adb reverse: ${error.message}`);
  }
  try {
    runAdb(adb, serial, ["shell", "settings", "put", "global", "http_proxy", previousProxy || ":0"]);
  } catch (error) {
    errors.push(`Could not restore Android proxy settings: ${error.message}`);
  }
  return errors;
};

const getPreviousProxy = (adb, serial) => normalizeProxy(
  runAdb(adb, serial, ["shell", "settings", "get", "global", "http_proxy"]),
);

const hasReverseMapping = (adb, serial) => runAdb(adb, serial, ["reverse", "--list"])
  .split(/\r?\n/)
  .some((line) => line.trim().endsWith(`tcp:${PORT} tcp:${PORT}`));

const configureDevice = (adb, serial) => {
  runAdb(adb, serial, ["reverse", `tcp:${PORT}`, `tcp:${PORT}`]);
  runAdb(adb, serial, ["shell", "settings", "put", "global", "http_proxy", `127.0.0.1:${PORT}`]);
  const configuredProxy = runAdb(adb, serial, ["shell", "settings", "get", "global", "http_proxy"]);
  if (!configuredProxy.includes(`127.0.0.1:${PORT}`)) {
    throw new Error(`Android proxy readback was unexpected: ${configuredProxy}`);
  }
};

const closeProxyServer = (server) => new Promise((resolve) => {
  if (!server?.listening) return resolve();
  server.close(() => resolve());
  server.destroyConnections?.();
});

export const createAndroidNetworkSupervisor = ({
  checkBackend = checkLocalBackend,
  resolveAdb = findAdb,
  getEmulators = listEmulators,
  readPreviousProxy = (adb, serial) => getPreviousProxy(adb, serial),
  configure = (adb, serial) => configureDevice(adb, serial),
  restore = ({ adb, serial, previousProxy }) => restoreNetwork({ adb, serial, previousProxy }),
  verifyConnection = async () => true,
  startProxy = startConnectProxy,
  acquireLock = acquireProxyLock,
  statePath = STATE_PATH,
  logger = console,
} = {}) => {
  let backendReady = false;
  let adb;
  let proxyServer;
  let releaseLock;
  let stopped = false;
  let noEmulatorNoticeShown = false;
  let savedStateLoaded = false;
  let stateManaged = false;
  const originalProxyBySerial = new Map();
  const connectedSerials = new Set();
  const reportedIssues = new Set();

  const issueOnce = (key, message) => {
    if (reportedIssues.has(key)) return;
    reportedIssues.add(key);
    logger.warn(`[Android networking] ${message}`);
  };

  const clearIssue = (key) => reportedIssues.delete(key);

  const persistState = () => {
    fs.writeFileSync(statePath, JSON.stringify({
      adb,
      devices: [...originalProxyBySerial].map(([serial, previousProxy]) => ({ serial, previousProxy })),
    }, null, 2));
    stateManaged = true;
  };

  const loadSavedState = () => {
    if (savedStateLoaded) return;
    savedStateLoaded = true;
    if (!fs.existsSync(statePath)) return;
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const devices = Array.isArray(saved.devices)
      ? saved.devices
      : saved.serial ? [{ serial: saved.serial, previousProxy: saved.previousProxy }] : [];
    for (const device of devices) {
      if (device?.serial && typeof device.previousProxy === "string") {
        originalProxyBySerial.set(device.serial, device.previousProxy);
      }
    }
    stateManaged = originalProxyBySerial.size > 0;
  };

  const tick = async () => {
    if (stopped) return;
    if (!backendReady) {
      try {
        await checkBackend();
        backendReady = true;
        clearIssue("backend");
        logger.log("[Android networking] Local API is ready; watching for Android emulators.");
      } catch (error) {
        issueOnce("backend", `${error.message} Android proxy will start after https://${TARGET_HOST}:${TARGET_PORT}/api/version passes its TLS-verified health check.`);
        return;
      }
    }

    try {
      adb ||= resolveAdb();
      clearIssue("adb");
    } catch (error) {
      issueOnce("adb", `${error.message} Android networking will retry while development continues.`);
      return;
    }

    let serials;
    try {
      serials = getEmulators(adb);
      clearIssue("adb-list");
    } catch (error) {
      issueOnce("adb-list", `Could not query Android emulators through ADB (${error.message}); retrying.`);
      return;
    }

    const present = new Set(serials);
    for (const serial of connectedSerials) {
      if (!present.has(serial)) {
        connectedSerials.delete(serial);
        logger.log(`[Android networking] Emulator ${serial} disconnected; it will be reconfigured if it returns.`);
      }
    }

    const uncertainConnections = new Set();
    for (const serial of connectedSerials) {
      if (!present.has(serial)) continue;
      try {
        if (!await verifyConnection(adb, serial)) {
          connectedSerials.delete(serial);
          logger.log(`[Android networking] Emulator ${serial} lost its ADB reverse mapping; restoring it.`);
        }
        clearIssue(`verify:${serial}`);
      } catch (error) {
        uncertainConnections.add(serial);
        issueOnce(`verify:${serial}`, `Could not verify emulator ${serial}'s ADB reverse mapping (${error.message}); retrying.`);
      }
    }

    if (serials.length === 0) {
      if (!noEmulatorNoticeShown) {
        logger.log("[Android networking] No authorized Android emulator is running; web and server development continue normally.");
        noEmulatorNoticeShown = true;
      }
      return;
    }
    noEmulatorNoticeShown = false;

    if (!proxyServer) {
      try {
        releaseLock = acquireLock();
        proxyServer = await startProxy();
        loadSavedState();
        clearIssue("proxy");
        logger.log(`[Android networking] CONNECT proxy listening on 127.0.0.1:${PORT}.`);
      } catch (error) {
        await closeProxyServer(proxyServer);
        proxyServer = undefined;
        releaseLock?.();
        releaseLock = undefined;
        issueOnce("proxy", `Could not start the Android proxy (${error.message}). Check port ${PORT} and stop any other proxy session; retrying.`);
        return;
      }
    }

    for (const serial of serials) {
      if (connectedSerials.has(serial) || uncertainConnections.has(serial)) continue;
      try {
        logger.log(`[Android networking] Configuring emulator ${serial}.`);
        if (!originalProxyBySerial.has(serial)) {
          const previousProxy = await readPreviousProxy(adb, serial);
          originalProxyBySerial.set(serial, previousProxy);
          persistState();
        }
        await configure(adb, serial);
        connectedSerials.add(serial);
        clearIssue(`device:${serial}`);
        logger.log(`[Android networking] Emulator ${serial} is connected to the local API proxy.`);
      } catch (error) {
        const previousProxy = originalProxyBySerial.get(serial);
        if (previousProxy !== undefined) {
          try {
            const restoreErrors = await restore({ adb, serial, previousProxy });
            if (restoreErrors.length) error.message += ` Cleanup also failed: ${restoreErrors.join("; ")}`;
          } catch (restoreError) {
            error.message += ` Cleanup also failed: ${restoreError.message}`;
          }
        }
        issueOnce(`device:${serial}`, `Could not configure emulator ${serial} (${error.message}); retrying.`);
      }
    }
  };

  const shutdown = async () => {
    if (stopped) return [];
    stopped = true;
    const errors = [];
    for (const [serial, previousProxy] of originalProxyBySerial) {
      try {
        const restoreErrors = await restore({ adb, serial, previousProxy });
        errors.push(...restoreErrors.map((message) => `${serial}: ${message}`));
      } catch (error) {
        errors.push(`${serial}: ${error.message}`);
      }
    }
    try {
      await closeProxyServer(proxyServer);
    } catch (error) {
      errors.push(`proxy listener: ${error.message}`);
    } finally {
      proxyServer = undefined;
      try { releaseLock?.(); } catch (error) { errors.push(`proxy lock: ${error.message}`); }
      releaseLock = undefined;
    }
    if (errors.length) logger.error(`[Android networking] Cleanup needs attention: ${errors.join("; ")} Reconnect the emulator, then run npm run cap:network:android:cleanup from client.`);
    else {
      if (stateManaged) fs.rmSync(statePath, { force: true });
      if (originalProxyBySerial.size) logger.log("[Android networking] Emulator proxy settings and ADB reverse mappings restored.");
    }
    return errors;
  };

  return { tick, shutdown };
};

const delayOrAbort = (signal, milliseconds) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const timer = setTimeout(done, milliseconds);
  function done() {
    clearTimeout(timer);
    signal?.removeEventListener("abort", done);
    resolve();
  }
  signal?.addEventListener("abort", done, { once: true });
});

export const watchAndroidNetwork = async ({ signal, intervalMs = POLL_INTERVAL_MS } = {}) => {
  const supervisor = createAndroidNetworkSupervisor({
    readPreviousProxy: (adb, serial) => getPreviousProxy(adb, serial),
    configure: (adb, serial) => configureDevice(adb, serial),
    restore: ({ adb, serial, previousProxy }) => restoreNetwork({ adb, serial, previousProxy }),
    verifyConnection: (adb, serial) => hasReverseMapping(adb, serial),
  });
  try {
    while (!signal?.aborted) {
      await supervisor.tick();
      await delayOrAbort(signal, intervalMs);
    }
  } finally {
    await supervisor.shutdown();
  }
};

const startConnectProxy = () => {
  const allowedExternalHosts = getAllowedExternalHosts();
  const clients = new Set();
  const server = net.createServer((client) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    let requestBuffer = Buffer.alloc(0);
    let connected = false;
    const onData = (chunk) => {
      requestBuffer = Buffer.concat([requestBuffer, chunk]);
      const headerEnd = requestBuffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      client.removeListener("data", onData);
      const headers = requestBuffer.subarray(0, headerEnd).toString("latin1");
      const firstLine = headers.split("\r\n", 1)[0];
      const match = /^CONNECT\s+([^\s]+)\s+HTTP\/1\.[01]$/i.exec(firstLine);
      const endpoint = match?.[1] || "";
      let target;
      try {
        target = new URL(`http://${endpoint}`);
      } catch {
        client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      if (target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
        client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      const port = Number(target.port || 80);
      const isLocalApi = hostname === TARGET_HOST && port === TARGET_PORT;
      if (!isLocalApi && (port !== 443 || !isAllowedExternalHost(hostname, allowedExternalHosts))) {
        client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      const connectUpstream = async () => {
        const address = isLocalApi
          ? { address: "127.0.0.1", family: 4 }
          : await resolvePublicAddress(hostname);
        const upstream = net.connect({ host: address.address, family: address.family, port: isLocalApi ? TARGET_PORT : 443 });
        upstream.once("connect", () => {
          connected = true;
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          const extra = requestBuffer.subarray(headerEnd + 4);
          if (extra.length) upstream.write(extra);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.once("error", () => {
          if (!connected) client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
          else client.destroy();
        });
        client.once("error", () => upstream.destroy());
        client.once("close", () => upstream.destroy());
      };
      void connectUpstream().catch(() => {
        if (!connected) client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        else client.destroy();
      });
    };
    client.on("data", onData);
    client.once("error", () => undefined);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, "127.0.0.1", () => {
      server.destroyConnections = () => clients.forEach((client) => client.destroy());
      resolve(server);
    });
  });
};

const setup = async () => {
  const releaseLock = acquireProxyLock();
  let server;
  let adb;
  let serial;
  let previousProxy;
  let stateWritten = false;
  let deviceTouched = false;
  try {
    if (fs.existsSync(STATE_PATH)) {
      throw new Error("Saved Android proxy state already exists. Run npm run cap:network:android:cleanup before starting another standalone session.");
    }
    adb = findAdb();
    serial = chooseDevice(adb, argument("--serial"));
    const trustsLocalMkcert = await checkLocalBackend();
    previousProxy = getPreviousProxy(adb, serial);
    server = await startConnectProxy();
    fs.writeFileSync(STATE_PATH, JSON.stringify({ adb, serial, previousProxy }, null, 2));
    stateWritten = true;
    deviceTouched = true;
    configureDevice(adb, serial);
    console.log(`Android device: ${serial}`);
    console.log(`CONNECT proxy: local API ${TARGET_HOST}:${TARGET_PORT}; allowlisted public HTTPS services on port 443`);
    console.log(`Local API TLS: validated${trustsLocalMkcert ? " with the existing mkcert root CA" : " using Node's default trust store"}`);
    console.log("Android debug build must trust the installed public mkcert root CA. The app contains no private key.");
    console.log("Proxy is running. Press Ctrl+C to restore the prior proxy settings, or use npm run cap:network:android:cleanup.");
  } catch (error) {
    const cleanupErrors = deviceTouched && serial && previousProxy !== undefined
      ? restoreNetwork({ adb, serial, previousProxy })
      : [];
    if (cleanupErrors.length && adb && serial && previousProxy !== undefined) {
      fs.writeFileSync(STATE_PATH, JSON.stringify({ adb, serial, previousProxy }, null, 2));
      stateWritten = true;
      error.message += ` Cleanup needs attention: ${cleanupErrors.join("; ")} Run npm run cap:network:android:cleanup after reconnecting the emulator.`;
    } else if (stateWritten) {
      fs.rmSync(STATE_PATH, { force: true });
    }
    await closeProxyServer(server);
    releaseLock();
    throw error;
  }
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const errors = restoreNetwork({ adb, serial, previousProxy });
    if (errors.length) errors.forEach((error) => console.error(error));
    if (!errors.length) fs.rmSync(STATE_PATH, { force: true });
    closeProxyServer(server).then(() => {
      releaseLock();
      process.exit(errors.length ? 1 : 0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

const cleanup = () => {
  const releaseLock = acquireProxyLock();
  try {
    const state = fs.existsSync(STATE_PATH)
      ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8"))
      : {};
    const adb = state.adb && fs.existsSync(state.adb) ? state.adb : findAdb();
    const requestedSerial = argument("--serial");
    const savedDevices = Array.isArray(state.devices)
      ? state.devices
      : state.serial ? [{ serial: state.serial, previousProxy: state.previousProxy }] : [];

    if (savedDevices.length === 0) {
      const serial = chooseDevice(adb, requestedSerial);
      const errors = restoreNetwork({ adb, serial, previousProxy: "" });
      if (errors.length) throw new Error(errors.join("\n"));
      console.log(`Android networking restored for ${serial}.`);
      return;
    }

    if (requestedSerial && !savedDevices.some(({ serial }) => serial === requestedSerial)) {
      throw new Error(`No saved Android proxy settings exist for ${requestedSerial}.`);
    }
    const connected = new Set(listDevices(adb));
    const remaining = [];
    const errors = [];
    let restoredCount = 0;
    for (const device of savedDevices) {
      if (requestedSerial && device.serial !== requestedSerial) {
        remaining.push(device);
        continue;
      }
      if (!connected.has(device.serial)) {
        remaining.push(device);
        errors.push(`${device.serial} is not connected and authorized; reconnect it and retry cleanup.`);
        continue;
      }
      const restoreErrors = restoreNetwork({ adb, serial: device.serial, previousProxy: device.previousProxy });
      if (restoreErrors.length) {
        remaining.push(device);
        errors.push(`${device.serial}: ${restoreErrors.join("; ")}`);
      } else {
        restoredCount += 1;
      }
    }
    if (remaining.length) {
      fs.writeFileSync(STATE_PATH, JSON.stringify({ adb, devices: remaining }, null, 2));
    } else {
      fs.rmSync(STATE_PATH, { force: true });
    }
    if (errors.length) throw new Error(errors.join("\n"));
    console.log(`Android networking restored for ${restoredCount} emulator${restoredCount === 1 ? "" : "s"}.`);
  } finally {
    releaseLock();
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (command === "setup") await setup();
  else if (command === "cleanup") cleanup();
  else throw new Error("Usage: node scripts/capacitor-android-network.mjs <setup|cleanup> [--adb path] [--serial id]");
}
