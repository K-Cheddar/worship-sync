import "dotenv/config";
import fs from "node:fs/promises";
import { getApps, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import { getFirebaseAdminRuntime } from "../server/firebaseAdminRuntime.js";
import {
  migrateServicePersistence,
  releasePreCutoverServiceMigrationLock,
} from "../server/servicePersistenceMigration.js";

const args = process.argv.slice(2);
const hasFlag = (flag) => args.includes(flag);
const getArg = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) || "";
const churchId = getArg("--church");
const projectId = getArg("--project") || process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || "demo-worship-sync";
const dryRun = !hasFlag("--apply") && !hasFlag("--release-lock");
const reportPath = getArg("--report");

if (hasFlag("--help")) {
  console.log([
    "Migrate one church's legacy service array to protocol v1.",
    "Usage:",
    "  node scripts/migrate-service-persistence.js --church=<church-id> [--dry-run]",
    "  node scripts/migrate-service-persistence.js --church=<church-id> --apply [--resume]",
    "  node scripts/migrate-service-persistence.js --church=<church-id> --release-lock",
    "Options:",
    "  --church=<id>   Required exact church ID; wildcards and --all are unsupported.",
    "  --dry-run       Inspect and verify conversion without writes (default).",
    "  --apply         Apply through per-record Admin transactions and enable protocol v1 last.",
    "  --resume        Resume the same interrupted source snapshot after review.",
    "  --release-lock  Clear a pre-cutover migration lock; rejected after protocol v1 is enabled.",
    "  --staging       Assert an explicitly configured staging project for remote runs.",
    "  --report=<path> Write a JSON report. Keep it outside the repository.",
    "  --project=<id>  Explicit Firebase project. Remote use is staging-only and requires SERVICE_PERSISTENCE_STAGING_PROJECT_ID.",
  ].join("\n"));
  process.exit(0);
}

if (!churchId || !/^[A-Za-z0-9_-]{1,128}$/.test(churchId)) {
  console.error("Provide one explicit valid --church=<church-id>.");
  process.exit(1);
}
if (hasFlag("--apply") && hasFlag("--release-lock")) {
  console.error("Choose either --apply or --release-lock.");
  process.exit(1);
}
if (hasFlag("--resume") && !hasFlag("--apply")) {
  console.error("--resume requires --apply.");
  process.exit(1);
}

const emulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const isStaging = hasFlag("--staging") &&
  process.env.FIREBASE_ENVIRONMENT === "staging" &&
  process.env.SERVICE_PERSISTENCE_STAGING_PROJECT_ID === projectId &&
  process.env.FIREBASE_PROJECT_ID === projectId;
if (!emulatorHost && !isStaging) {
  console.error("This migration only runs against the RTDB emulator or an explicitly labeled staging project.");
  process.exit(1);
}
if (projectId.toLowerCase().includes("prod") || projectId.toLowerCase().includes("production")) {
  console.error("Production project IDs are not supported by this migration command.");
  process.exit(1);
}

let database;
if (emulatorHost) {
  const namespace = process.env.RTDB_NAMESPACE || `${projectId}-default-rtdb`;
  const appName = `service-persistence-migration-${process.pid}`;
  const app = initializeApp({
    projectId,
    databaseURL: `https://${namespace}.firebaseio.com`,
  }, appName);
  database = getDatabase(app);
} else {
  if (dryRun && !hasFlag("--staging")) {
    console.error("Remote dry runs require --staging and the staging project assertion.");
    process.exit(1);
  }
  const runtime = getFirebaseAdminRuntime();
  if (!runtime?.rtdb) {
    console.error("Firebase Admin staging credentials and FIREBASE_DATABASE_URL are required.");
    process.exit(1);
  }
  database = runtime.rtdb;
}

try {
  const result = hasFlag("--release-lock")
    ? await releasePreCutoverServiceMigrationLock({ database, churchId })
    : await migrateServicePersistence({
      database,
      churchId,
      dryRun,
      resume: hasFlag("--resume"),
    });
  if (reportPath) {
    await fs.writeFile(reportPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    console.log(`Service persistence report written: ${reportPath}`);
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.status === "blocked") process.exitCode = 2;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
} finally {
  const app = getApps().find((entry) => entry.name.startsWith("service-persistence-migration-"));
  if (app) await app.delete();
}
