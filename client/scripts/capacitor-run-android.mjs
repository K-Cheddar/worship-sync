import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(scriptDir, "..");
const argIndex = process.argv.indexOf("--serial");
const requestedSerial = argIndex >= 0 ? process.argv[argIndex + 1] || "" : "";

const validation = spawnSync(
  process.execPath,
  [path.join(scriptDir, "verify-android-build-config.mjs"), "--development", "--verify-synced-assets"],
  { cwd: clientDir, stdio: "inherit", env: process.env },
);
if (validation.error) throw validation.error;
if (validation.status !== 0) {
  throw new Error("Android development API and staged assets must be verified before installation.");
}

const findAdb = () => {
  const candidates = [
    process.env.ADB_PATH,
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, "platform-tools", "adb.exe"),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", "adb.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    return execFileSync(process.platform === "win32" ? "where.exe" : "which", ["adb"], {
      encoding: "utf8",
    }).split(/\r?\n/)[0].trim();
  } catch {
    throw new Error("ADB was not found. Set ANDROID_HOME or ADB_PATH before running the app.");
  }
};

const adb = findAdb();
const devicesOutput = execFileSync(adb, ["devices", "-l"], { encoding: "utf8" });
const devices = devicesOutput
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.trim().split(/\s+/))
  .filter((parts) => parts.length > 1 && parts[1] === "device")
  .map(([serial]) => serial);
const target = requestedSerial || process.env.CAPACITOR_ANDROID_TARGET ||
  (devices.length === 1 ? devices[0] : "");
if (!target || !devices.includes(target)) {
  throw new Error(
    devices.length === 0
      ? "No connected and authorized Android device was found. Start an emulator or connect a device."
      : `Choose one connected device with --serial <id>. Available: ${devices.join(", ")}`,
  );
}

const cli = path.join(clientDir, "node_modules", "@capacitor", "cli", "bin", "capacitor");
const result = spawnSync(
  process.execPath,
  [cli, "run", "android", "--target", target],
  { cwd: clientDir, stdio: "inherit", env: process.env },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
