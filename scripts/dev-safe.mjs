import { spawn } from "node:child_process";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const child = spawn(npm, ["run", "dev"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: {
    ...process.env,
    WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY: "true",
    WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS: "true",
    SCHEDULE_BULK_DISPATCH_ENABLED: "false",
    COUCHDB_AUTH_MODE: process.env.COUCHDB_AUTH_MODE || "legacy",
  },
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => child.kill(signal));
}

child.once("error", (error) => {
  console.error(`Could not start the safe development services: ${error.message}`);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  process.exitCode = signal ? 1 : code ?? 1;
});
