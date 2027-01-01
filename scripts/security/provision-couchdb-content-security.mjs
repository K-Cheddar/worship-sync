#!/usr/bin/env node

import {
  applyWorshipSyncContentDatabaseSecurity,
  inspectWorshipSyncContentDatabaseSecurity,
} from "../../server/couchContentDatabase.js";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const confirmProductionChange = args.includes("--confirm-production-change");
const databaseKeys = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--database-key" && args[index + 1]) {
    databaseKeys.push(args[index + 1]);
    index += 1;
  }
}

if (!databaseKeys.length || args.some((arg) => !["--apply", "--confirm-production-change", "--database-key"].includes(arg) && !databaseKeys.includes(arg))) {
  console.error(
    "Usage: node scripts/security/provision-couchdb-content-security.mjs [--apply] [--confirm-production-change] --database-key <contentDatabaseKey> [--database-key <key> ...]",
  );
  process.exit(2);
}

if (process.env.NODE_ENV === "production" && apply && !confirmProductionChange) {
  console.error("Production writes require --confirm-production-change after the approved change window and backup are verified.");
  process.exit(2);
}

for (const databaseKey of databaseKeys) {
  try {
    const inspection = await inspectWorshipSyncContentDatabaseSecurity(databaseKey);
    console.log(
      `${inspection.secured ? "READY" : inspection.exists ? "NEEDS_BACKFILL" : "MISSING"} ${inspection.dbName} role=${inspection.expectedMemberRole}`,
    );
    if (!apply || !inspection.exists || inspection.secured) continue;

    await applyWorshipSyncContentDatabaseSecurity(inspection.dbName);
    const verified = await inspectWorshipSyncContentDatabaseSecurity(inspection.dbName);
    if (!verified.secured) {
      throw new Error("Post-backfill verification failed.");
    }
    console.log(`APPLIED_AND_VERIFIED ${verified.dbName}`);
  } catch (error) {
    console.error(
      `FAILED ${databaseKey}: ${error?.statusCode || "request"} ${error?.message || "security operation failed"}`,
    );
    process.exitCode = 1;
  }
}

if (!apply) {
  console.log("Inspection only. Pass --apply for a reviewed staging backfill, or add --confirm-production-change only during an approved production change window.");
}
