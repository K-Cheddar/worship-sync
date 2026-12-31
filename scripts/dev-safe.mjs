import { spawn } from "node:child_process";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({ override: false });
dotenv.config({ path: ["client/.env.local", "client/.env"], override: false });

export const getSafeDevelopmentEnvironment = (environment = process.env) => ({
  ...environment,
  WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY: "true",
  WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS: "true",
  SCHEDULE_BULK_DISPATCH_ENABLED: "false",
  COUCHDB_AUTH_MODE: environment.COUCHDB_AUTH_MODE || "legacy",
  VITE_COUCHDB_AUTH_MODE: environment.VITE_COUCHDB_AUTH_MODE || environment.COUCHDB_AUTH_MODE || "legacy",
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const child = spawn(npm, ["run", "dev"], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: getSafeDevelopmentEnvironment(),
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
}
