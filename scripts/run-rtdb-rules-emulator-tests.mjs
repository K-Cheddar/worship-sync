import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projectId = "demo-worship-sync";
const firebaseCommand = process.platform === "win32" ? "npx.cmd" : "npx";
const isolatedCliConfig = path.join(os.tmpdir(), "worship-sync-firebase-cli-config");

for (const ruleset of ["baseline", "candidate"]) {
  const config = `firebase.rtdb-${ruleset}-emulator.json`;
  console.log(`\nRunning ${ruleset} RTDB emulator rules...`);
  const args = [
    "emulators:exec",
    "--only", "database",
    "--project", projectId,
    "--config", config,
  ];
  const commandLine = `${firebaseCommand} --yes firebase-tools@14.4.0 ${args.join(" ")} "node --import tsx --test server/rtdbRulesEmulator.test.js"`;
  const result = spawnSync(process.platform === "win32" ? "powershell.exe" : "sh",
    process.platform === "win32" ? ["-NoProfile", "-Command", commandLine] : ["-lc", commandLine], {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      APPDATA: isolatedCliConfig,
      XDG_CONFIG_HOME: isolatedCliConfig,
      GCLOUD_PROJECT: projectId,
      RTDB_NAMESPACE: `${projectId}-default-rtdb`,
      RTDB_EMULATOR_PORT: "9100",
      RTDB_RULESET: ruleset,
      FIREBASE_DATABASE_EMULATOR_HOST: "127.0.0.1:9100",
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
