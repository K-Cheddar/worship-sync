import "dotenv/config";
import { FieldPath } from "firebase-admin/firestore";
import { getFirebaseAdminRuntime } from "../server/firebaseAdminRuntime.js";
import {
  TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION,
  scheduleQueryIndexFields,
} from "../server/scheduleAssignmentIndex.js";

const args = process.argv.slice(2);
const getArg = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1).trim() || "";
const hasFlag = (name) => args.includes(name);

if (hasFlag("--help")) {
  console.log(`Usage: node scripts/backfill-team-schedule-assignment-index.js --church-id=<id> [--limit=250] [--after-id=<id>] [--apply]\n\nPreview one page without --apply. Run audit-team-schedule-query-index.js first. Apply pages in order using nextAfterId. Version ${TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION} covers member, occurrence, and period-date indexes. Each update re-reads the current schedule in a transaction and is safe to retry. A schedule with no recoverable period date stops the page and must be repaired before continuing.`);
  process.exit(0);
}

const churchId = getArg("--church-id");
const afterId = getArg("--after-id");
const apply = hasFlag("--apply");
const limit = Number.parseInt(getArg("--limit") || "250", 10);
if (!churchId || churchId.length > 160) {
  console.error("--church-id is required and must be 160 characters or fewer.");
  process.exit(1);
}
if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
  console.error("--limit must be a whole number between 1 and 500.");
  process.exit(1);
}

const db = getFirebaseAdminRuntime()?.db;
if (!db) {
  console.error("Firebase Admin Firestore is not configured.");
  process.exit(1);
}

const schedules = db.collection("teamSchedules");
const coverageRef = db.collection("teamScheduleAssignmentIndexCoverage").doc(churchId);

const run = async () => {
  const coverageSnapshot = await coverageRef.get();
  const coverage = coverageSnapshot.exists ? coverageSnapshot.data() : null;
  const churchSnapshot = await db.collection("churches").doc(churchId).get();
  const timeZone = String(churchSnapshot.data()?.serviceTimeZone || "UTC");
  if (apply) {
    if (coverage?.status === "ready" && coverage.version === TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION) {
      throw new Error("This church's assignment index is already marked ready.");
    }
    const expectedAfterId = coverage?.status === "building" &&
        coverage?.version === TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION
      ? String(coverage.lastProcessedId || "")
      : "";
    if (afterId !== expectedAfterId) {
      throw new Error(`Continue from the coverage cursor ${expectedAfterId || "(start)"}.`);
    }
    if (coverage?.status !== "building" ||
        coverage?.version !== TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION) {
      await coverageRef.set({
        churchId,
        status: "building",
        version: TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION,
        startedAt: new Date().toISOString(),
        lastProcessedId: "",
      }, { merge: false });
    }
  }

  let query = schedules.where("churchId", "==", churchId).orderBy(FieldPath.documentId());
  if (afterId) query = query.startAfter(afterId);
  const snapshot = await query.limit(limit).get();
  const result = {
    churchId,
    dryRun: !apply,
    inspected: snapshot.size,
    wouldUpdate: 0,
    updated: 0,
    alreadyCurrent: 0,
    missingDuringUpdate: 0,
    unresolvablePeriod: 0,
    failed: [],
  };

  for (const document of snapshot.docs) {
    const desired = scheduleQueryIndexFields(document.data(), timeZone);
    if (!desired) {
      result.unresolvablePeriod += 1;
      result.failed.push({ id: document.id, issue: "unresolvable_period" });
      console.error(`Schedule ${document.id} has no recoverable period dates; repair it before continuing.`);
      break;
    }
    const stored = document.data();
    const indexesAreCurrent = ["assignedMemberIds", "occurrenceIds"].every((field) =>
      Array.isArray(stored[field]) && stored[field].length === desired[field].length &&
      stored[field].every((value) => desired[field].includes(value))) &&
      stored.startDate === desired.startDate && stored.endDate === desired.endDate;
    if (indexesAreCurrent) {
      result.alreadyCurrent += 1;
      continue;
    }
    result.wouldUpdate += 1;
    if (!apply) continue;
    try {
      const updated = await db.runTransaction(async (transaction) => {
        const latest = await transaction.get(document.ref);
        if (!latest.exists) return "missing";
        const current = scheduleQueryIndexFields(latest.data(), timeZone);
        if (!current) throw new Error("UnresolvableSchedulePeriod");
        const currentStored = latest.data();
        const currentIndexesAreFresh = ["assignedMemberIds", "occurrenceIds"].every((field) =>
          Array.isArray(currentStored[field]) && currentStored[field].length === current[field].length &&
          currentStored[field].every((value) => current[field].includes(value))) &&
          currentStored.startDate === current.startDate && currentStored.endDate === current.endDate;
        if (currentIndexesAreFresh) {
          return "current";
        }
        transaction.update(document.ref, current);
        return "updated";
      });
      if (updated === "updated") result.updated += 1;
      else if (updated === "missing") result.missingDuringUpdate += 1;
      else result.alreadyCurrent += 1;
    } catch (error) {
      result.failed.push({ id: document.id, name: error?.name || "Error" });
      console.error(`Could not update schedule ${document.id}:`, error?.name || "Error");
    }
  }

  const lastPageId = snapshot.docs.at(-1)?.id || afterId;
  const nextAfterId = snapshot.size === limit ? snapshot.docs.at(-1)?.id || "" : "";
  const complete = snapshot.size < limit && result.failed.length === 0;
  if (apply && result.failed.length === 0) {
    await coverageRef.set({
      churchId,
      version: TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION,
      status: complete ? "ready" : "building",
      lastProcessedId: lastPageId,
      ...(complete ? { completedAt: new Date().toISOString() } : {}),
      updatedAt: new Date().toISOString(),
    }, { merge: true });
  }

  console.log(JSON.stringify({
    ...result,
    complete: apply && complete,
    nextAfterId: result.failed.length
      ? afterId || null
      : complete ? null : nextAfterId || lastPageId || null,
  }, null, 2));
  if (result.failed.length) process.exitCode = 1;
};

run().catch((error) => {
  console.error("Assignment index backfill failed:", error?.message || error);
  process.exitCode = 1;
});
