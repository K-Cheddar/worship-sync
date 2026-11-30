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

const startConnectProxy = () => {
  const allowedExternalHosts = getAllowedExternalHosts();
  const server = net.createServer((client) => {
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
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
};

const setup = async () => {
  const adb = findAdb();
  const serial = chooseDevice(adb, argument("--serial"));
  const trustsLocalMkcert = await checkLocalBackend();
  const savedProxy = runAdb(adb, serial, ["shell", "settings", "get", "global", "http_proxy"]);
  const previousProxy = savedProxy === "null" || savedProxy === ":0" ? "" : savedProxy;
  const server = await startConnectProxy();
  try {
    runAdb(adb, serial, ["reverse", `tcp:${PORT}`, `tcp:${PORT}`]);
    runAdb(adb, serial, ["shell", "settings", "put", "global", "http_proxy", `127.0.0.1:${PORT}`]);
    const configuredProxy = runAdb(adb, serial, ["shell", "settings", "get", "global", "http_proxy"]);
    if (!configuredProxy.includes(`127.0.0.1:${PORT}`)) {
      throw new Error(`Android proxy readback was unexpected: ${configuredProxy}`);
    }
    fs.writeFileSync(STATE_PATH, JSON.stringify({ adb, serial, previousProxy }, null, 2));
  } catch (error) {
    restoreNetwork({ adb, serial, previousProxy });
    server.close();
    throw error;
  }
  console.log(`Android device: ${serial}`);
  console.log(`CONNECT proxy: local API ${TARGET_HOST}:${TARGET_PORT}; allowlisted public HTTPS services on port 443`);
  console.log(`Local API TLS: validated${trustsLocalMkcert ? " with the existing mkcert root CA" : " using Node's default trust store"}`);
  console.log("Android debug build must trust the installed public mkcert root CA. The app contains no private key.");
  console.log("Proxy is running. Press Ctrl+C to restore the prior proxy settings, or use npm run cap:network:android:cleanup.");
  const shutdown = () => {
    const errors = restoreNetwork({ adb, serial, previousProxy });
    if (errors.length) errors.forEach((error) => console.error(error));
    server.close(() => process.exit(errors.length ? 1 : 0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

const cleanup = () => {
  const adb = findAdb();
  const state = fs.existsSync(STATE_PATH)
    ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8"))
    : {};
  const serial = chooseDevice(adb, argument("--serial") || state.serial || "");
  const errors = restoreNetwork({ adb, serial, previousProxy: state.previousProxy });
  if (fs.existsSync(STATE_PATH)) fs.rmSync(STATE_PATH, { force: true });
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`Android networking restored for ${serial}.`);
};

const command = process.argv[2];
if (command === "setup") await setup();
else if (command === "cleanup") cleanup();
else throw new Error("Usage: node scripts/capacitor-android-network.mjs <setup|cleanup> [--adb path] [--serial id]");
