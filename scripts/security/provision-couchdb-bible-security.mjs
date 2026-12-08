#!/usr/bin/env node

import {
  applyWorshipSyncBibleDatabaseSecurity,
  BIBLE_DATABASE_NAME,
  inspectWorshipSyncBibleDatabaseSecurity,
} from "../../server/couchBibleDatabase.js";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const confirmProductionChange = args.includes("--confirm-production-change");
if (args.some((arg) => !["--apply", "--confirm-production-change"].includes(arg))) {
  console.error("Usage: node scripts/security/provision-couchdb-bible-security.mjs [--apply] [--confirm-production-change]");
  process.exit(2);
}
if (process.env.NODE_ENV === "production" && apply && !confirmProductionChange) {
  console.error("Production writes require --confirm-production-change after the approved change window and backup are verified.");
  process.exit(2);
}

try {
  const inspection = await inspectWorshipSyncBibleDatabaseSecurity();
  console.log(`${inspection.secured ? "READY" : inspection.exists ? "NEEDS_BACKFILL" : "MISSING"} ${BIBLE_DATABASE_NAME} role=${inspection.expectedMemberRole}`);
  if (!apply) {
    console.log("Inspection only. Pass --apply for a reviewed non-production security backfill.");
    process.exit(inspection.exists && !inspection.secured ? 1 : 0);
  }
  if (!inspection.exists) {
    console.error("The Bible database is missing; provisioning will not create or migrate it.");
    process.exit(1);
  }
  if (inspection.secured) {
    console.log(`ALREADY_SECURED ${BIBLE_DATABASE_NAME}`);
    process.exit(0);
  }
  await applyWorshipSyncBibleDatabaseSecurity();
  const verified = await inspectWorshipSyncBibleDatabaseSecurity();
  if (!verified.secured) throw new Error("Post-backfill verification failed.");
  console.log(`APPLIED_AND_VERIFIED ${verified.dbName}`);
} catch (error) {
  console.error(`FAILED ${BIBLE_DATABASE_NAME}: ${error?.statusCode || "request"} ${error?.message || "security operation failed"}`);
  process.exitCode = 1;
}
