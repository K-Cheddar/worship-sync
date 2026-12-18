import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projectId = "demo-worshipsync";
const firebaseCommand = process.platform === "win32" ? "firebase.cmd" : "firebase";
const cliConfig = path.join(os.tmpdir(), "worship-sync-authz-firebase-cli");
const args = [
  "emulators:exec",
  "--only", "firestore,database,auth",
  "--project", projectId,
  "--config", "firebase.authz-emulator.json",
  '"node --import tsx --test server/authorizationPropagation.firestore-rtdb.test.js server/realtimeAuth.auth-emulator.test.js"',
];
const env = {
  ...process.env,
  APPDATA: cliConfig,
  XDG_CONFIG_HOME: cliConfig,
  GCLOUD_PROJECT: projectId,
  GOOGLE_CLOUD_PROJECT: projectId,
  RTDB_NAMESPACE: `${projectId}-default-rtdb`,
  RTDB_EMULATOR_PORT: "9100",
  FIREBASE_DATABASE_EMULATOR_HOST: "127.0.0.1:9100",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIRESTORE_EMULATOR_REQUIRED: "true",
  AUTHZ_EMULATORS_REQUIRED: "true",
  FIREBASE_PROJECT_ID: "",
  FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "",
};

console.log(`Running cross-store authorization integration tests in isolated project ${projectId}...`);
const result = process.platform === "win32"
  ? spawnSync("powershell.exe", ["-NoProfile", "-Command", `${firebaseCommand} ${args.join(" ")}`], {
      cwd: root,
      stdio: "inherit",
      env,
    })
  : spawnSync(firebaseCommand, args.slice(0, -1).concat(args.at(-1).slice(1, -1)), {
      cwd: root,
      stdio: "inherit",
      env,
    });

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
