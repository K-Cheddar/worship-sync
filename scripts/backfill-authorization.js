import fs from "node:fs";
import path from "node:path";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { createAuthorizationBackfill } from "../server/authorizationBackfill.js";
import { createAuthorizationOutboxWorker } from "../server/authorizationOutboxWorker.js";

const args = process.argv.slice(2);
const getArg = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const hasFlag = (name) => args.includes(name);
const churchId = String(getArg("--church") || "").trim();
const dryRun = !hasFlag("--apply");
const pageSize = Number(getArg("--page-size") || 100);
const maxDocuments = Number(getArg("--max-documents") || 5_000);
const projectId = String(getArg("--project") || "").trim();
const emulatorEnabled = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST,
);
const productionApproved = hasFlag("--allow-production");
const reportPath = path.resolve(getArg("--report") || `authorization-backfill-${churchId || "unscoped"}.json`);
const checkpointPath = path.resolve(getArg("--checkpoint") || `${reportPath}.checkpoint.json`);

const usage = `
Backfill server-owned membership and device authorization records.

Usage:
  node scripts/backfill-authorization.js --church=<churchId> [--dry-run]
  node scripts/backfill-authorization.js --church=<churchId> --apply [--page-size=100] [--max-documents=5000]

Options:
  --resume                 Resume from the checkpoint next to the report.
  --report=<path>          JSON report path (default: authorization-backfill-<church>.json).
  --checkpoint=<path>      Cursor checkpoint path (default: <report>.checkpoint.json).
  --project=<id>           Must match GCLOUD_PROJECT or GOOGLE_CLOUD_PROJECT.
  --allow-production       Required for any production project access. Apply also
                           requires --confirm-church=<churchId>.

Dry-run is the default. This command never deletes or reactivates an identity.
`;

const fail = (message) => {
  console.error(message);
  console.error(usage);
  process.exit(2);
};

if (!churchId) fail("An explicit --church=<churchId> is required.");
if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500) {
  fail("--page-size must be an integer from 1 through 500.");
}
if (!Number.isSafeInteger(maxDocuments) || maxDocuments < 1 || maxDocuments > 100_000) {
  fail("--max-documents must be an integer from 1 through 100000.");
}

const activeProjectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";
if (!projectId || !activeProjectId || projectId !== activeProjectId) {
  fail("Pass --project and ensure it exactly matches GCLOUD_PROJECT or GOOGLE_CLOUD_PROJECT.");
}
if (!emulatorEnabled && !productionApproved) {
  fail("Non-emulator access is disabled unless --allow-production is explicitly supplied.");
}
if (emulatorEnabled && productionApproved) {
  fail("Do not combine --allow-production with emulator endpoints.");
}
if (!emulatorEnabled && hasFlag("--apply") && getArg("--confirm-church") !== churchId) {
  fail("Production apply requires --confirm-church=<same church ID>.");
}
if (productionApproved && projectId.startsWith("demo-")) {
  fail("A demo emulator project cannot be used with --allow-production.");
}

let resume = {};
if (hasFlag("--resume")) {
  try {
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    if (checkpoint.churchId !== churchId || checkpoint.projectId !== projectId) {
      fail("The checkpoint church/project does not match this run.");
    }
    resume = checkpoint.after || {};
  } catch (error) {
    fail(`Could not read the requested checkpoint (${error?.code || error?.name || "invalid_file"}).`);
  }
}

const app = initializeApp({ projectId }, `authorization-backfill-${process.pid}`);
const db = getFirestore(app);
const rtdb = getDatabase(app);
const service = createAuthorizationBackfill({
  firestore: db,
  realtimeDatabase: rtdb,
  pageSize,
  logger: (entry) => console.log(JSON.stringify(entry)),
});

const persistCheckpoint = (after) => {
  fs.writeFileSync(checkpointPath, JSON.stringify({
    schemaVersion: 1,
    churchId,
    projectId,
    dryRun,
    after,
    updatedAt: new Date().toISOString(),
  }, null, 2));
};

try {
  console.log(`${dryRun ? "Dry run" : "Apply"} authorization backfill for church ${churchId} in project ${projectId}.`);
  let serviceProgressCursor = resume;
  const report = await service.run({
    churchId,
    dryRun,
    after: resume,
    maxDocuments,
    onProgress: ({ collection, lastDocumentId }) => {
      if (lastDocumentId) {
        serviceProgressCursor = { ...serviceProgressCursor, [collection]: lastDocumentId };
        persistCheckpoint(serviceProgressCursor);
      }
    },
  });
  if (report.lastDocumentIdByCollection) persistCheckpoint(report.lastDocumentIdByCollection);
  let propagation = null;
  if (!dryRun) {
    const worker = createAuthorizationOutboxWorker({
      getFirestore: () => db,
      getRealtimeDatabase: () => rtdb,
      logger: (entry) => console.log(JSON.stringify(entry)),
    });
    propagation = await worker.runOnce();
  }
  const output = { ...report, projectId, propagation };
  fs.writeFileSync(reportPath, JSON.stringify(output, null, 2));
  console.log(JSON.stringify({
    event: "authorization.backfill.report",
    reportPath,
    checkpointPath,
    churchId,
    dryRun,
    inspected: report.inspected,
    missingRevisionFields: report.missingRevisionFields,
    missingRtdbRecords: report.missingRtdbRecords,
    requiringReconciliation: report.requiringReconciliation,
    inactiveOrRevoked: report.inactiveOrRevoked,
    invalidOrAmbiguous: report.invalidOrAmbiguous,
    errors: report.errors.length,
    complete: report.complete,
    propagation,
  }));
  if (!report.complete || report.errors.length || report.invalidOrAmbiguous) process.exitCode = 1;
} finally {
  await deleteApp(app);
}
