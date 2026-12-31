import "dotenv/config";
import { FieldPath } from "firebase-admin/firestore";
import { getFirebaseAdminRuntime } from "../server/firebaseAdminRuntime.js";
import {
  TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION,
  scheduleAssignedMemberIds,
  scheduleQueryIndexFields,
} from "../server/scheduleAssignmentIndex.js";
import { resolveOccurrenceServiceDate } from "../shared/teamScheduleOccurrences.ts";

const args = process.argv.slice(2);
const churchId = args.find((arg) => arg.startsWith("--church-id="))?.slice(12).trim() || "";
const limitArg = args.find((arg) => arg.startsWith("--page-size="))?.slice(12).trim() || "500";
const assertReleaseReady = args.includes("--assert-release-ready");
const pageSize = Number.parseInt(limitArg, 10);
if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
  console.error("--page-size must be a whole number between 1 and 500.");
  process.exit(1);
}

const db = getFirebaseAdminRuntime()?.db;
if (!db) {
  console.error("Firebase Admin Firestore is not configured.");
  process.exit(1);
}

const validDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const sameValues = (left, right) => Array.isArray(left) &&
  [...left].sort().join("\u0000") === [...right].sort().join("\u0000");

const run = async () => {
  const counts = {
    scheduleDocuments: 0,
    churches: 0,
    missingOrInvalidPeriod: 0,
    unresolvableOccurrenceDate: 0,
    periodDoesNotCoverOccurrences: 0,
    missingOrStaleAssignedMemberIds: 0,
    missingOrStaleOccurrenceIds: 0,
    assignmentOccurrenceWithoutRecord: 0,
    activeAssignedOccurrenceWithoutRecord: 0,
    unresolvablePeriod: 0,
    coverageReadyChurches: 0,
    coverageMissingOrStaleChurches: 0,
  };
  const timeZones = new Map();
  let cursor = null;
  let page;
  do {
    let query = db.collection("teamSchedules");
    if (churchId) query = query.where("churchId", "==", churchId);
    query = query.orderBy(FieldPath.documentId()).limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    page = await query.get();
    for (const document of page.docs) {
      const schedule = document.data();
      counts.scheduleDocuments += 1;
      const scheduleChurchId = String(schedule.churchId || "");
      if (!timeZones.has(scheduleChurchId)) {
        const churchSnapshot = scheduleChurchId
          ? await db.collection("churches").doc(scheduleChurchId).get()
          : null;
        const coverageSnapshot = scheduleChurchId
          ? await db.collection("teamScheduleAssignmentIndexCoverage").doc(scheduleChurchId).get()
          : null;
        const coverage = coverageSnapshot?.exists ? coverageSnapshot.data() : null;
        if (coverage?.status === "ready" && coverage.version === TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION) {
          counts.coverageReadyChurches += 1;
        } else {
          counts.coverageMissingOrStaleChurches += 1;
        }
        timeZones.set(scheduleChurchId, churchSnapshot?.exists
          ? String(churchSnapshot.data()?.serviceTimeZone || "UTC")
          : "UTC");
        counts.churches = timeZones.size;
      }
      const timeZone = timeZones.get(scheduleChurchId) || "UTC";
      const expected = scheduleQueryIndexFields(schedule, timeZone);
      for (const occurrence of Array.isArray(schedule.occurrences) ? schedule.occurrences : []) {
        if (!resolveOccurrenceServiceDate(occurrence, timeZone)) {
          counts.unresolvableOccurrenceDate += 1;
        }
      }
      if (!validDate(schedule.startDate) || !validDate(schedule.endDate) || schedule.startDate > schedule.endDate) {
        counts.missingOrInvalidPeriod += 1;
      }
      if (!expected) {
        counts.unresolvablePeriod += 1;
      } else if (schedule.startDate !== expected.startDate || schedule.endDate !== expected.endDate) {
        counts.periodDoesNotCoverOccurrences += 1;
      }
      const assignmentKeys = Object.keys(schedule.assignments && typeof schedule.assignments === "object" ? schedule.assignments : {});
      const occurrenceKeys = new Set((Array.isArray(schedule.occurrences) ? schedule.occurrences : [])
        .map((occurrence) => occurrence?.occurrenceId).filter(Boolean));
      const orphanedAssignments = assignmentKeys.filter((id) => !occurrenceKeys.has(id));
      if (orphanedAssignments.length) counts.assignmentOccurrenceWithoutRecord += orphanedAssignments.length;
      if (!schedule.archivedAt && schedule.published !== false) {
        counts.activeAssignedOccurrenceWithoutRecord += orphanedAssignments.filter((id) =>
          scheduleAssignedMemberIds({ [id]: schedule.assignments?.[id] }).length > 0,
        ).length;
      }
      if (!sameValues(schedule.assignedMemberIds, expected?.assignedMemberIds || [])) {
        counts.missingOrStaleAssignedMemberIds += 1;
      }
      if (!sameValues(schedule.occurrenceIds, expected?.occurrenceIds || [])) {
        counts.missingOrStaleOccurrenceIds += 1;
      }
    }
    cursor = page.docs.at(-1) || null;
  } while (page.size === pageSize);

  const blockingCountKeys = [
    "missingOrInvalidPeriod",
    "unresolvableOccurrenceDate",
    "periodDoesNotCoverOccurrences",
    "missingOrStaleAssignedMemberIds",
    "missingOrStaleOccurrenceIds",
    "assignmentOccurrenceWithoutRecord",
    "activeAssignedOccurrenceWithoutRecord",
    "unresolvablePeriod",
    "coverageMissingOrStaleChurches",
  ];
  const releaseReady = blockingCountKeys.every((key) => counts[key] === 0);
  console.log(JSON.stringify({
    readOnly: true,
    releaseReady,
    releaseReadinessAsserted: assertReleaseReady,
    projectId: process.env.FIREBASE_PROJECT_ID || getFirebaseAdminRuntime()?.db?.app?.options?.projectId || "configured-project",
    churchFilterApplied: Boolean(churchId),
    counts,
  }, null, 2));
  if (assertReleaseReady && !releaseReady) process.exitCode = 1;
};

run().catch((error) => {
  const code = error?.code ? ` (${String(error.code).slice(0, 48)})` : "";
  const message = String(error?.message || "").replace(/\s+/g, " ").trim().slice(0, 240);
  console.error(`Schedule query-index audit failed: ${error?.name || "Error"}${code}${message ? `: ${message}` : ""}`);
  process.exitCode = 1;
});
