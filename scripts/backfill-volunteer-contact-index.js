import "dotenv/config";
import { getFirebaseAdminRuntime } from "../server/firebaseAdminRuntime.js";
import { createVolunteerContactIndex } from "../server/volunteerContactIndex.js";

const args = process.argv.slice(2);
const getArgValue = (flag) => args.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1).trim() || "";
if (args.includes("--help")) {
  console.log([
    "Inspect or maintain church-scoped volunteer contact-index coverage.",
    "",
    "Read-only:",
    "  node scripts/backfill-volunteer-contact-index.js --project-id=<project> --church=<church-id> --inspect-only [--max-members=10000]",
    "Mutating (requires --apply):",
    "  node scripts/backfill-volunteer-contact-index.js --project-id=<project> --church=<church-id> --audit-only --apply",
    "  node scripts/backfill-volunteer-contact-index.js --project-id=<project> --church=<church-id> --backfill --apply",
    "",
    "The explicit project ID must match FIREBASE_PROJECT_ID. Inspection does not change coverage markers or roster documents.",
  ].join("\n"));
  process.exit(0);
}
const projectId = getArgValue("--project-id");
const churchId = getArgValue("--church");
const projectArguments = args.filter((arg) => arg.startsWith("--project-id="));
const churchArguments = args.filter((arg) => arg.startsWith("--church="));
const modes = ["--inspect-only", "--audit-only", "--backfill"].filter((mode) => args.includes(mode));
const operationArguments = args.filter((arg) => ["--inspect-only", "--audit-only", "--backfill"].includes(arg));
const maxMemberArguments = args.filter((arg) => arg.startsWith("--max-members="));
const applyArguments = args.filter((arg) => arg === "--apply");
const apply = args.includes("--apply");
const secret = process.env.AUTH_VOLUNTEER_PORTAL_SECRET;
const maxMembers = Number(getArgValue("--max-members") || 10_000);
const allowedArguments = new Set([
  ...projectArguments,
  ...churchArguments,
  ...modes,
  ...applyArguments,
  ...maxMemberArguments,
]);
if (projectArguments.length !== 1 || churchArguments.length !== 1 ||
    operationArguments.length !== 1 || modes.length !== 1 || applyArguments.length > 1 ||
    maxMemberArguments.length > 1 ||
    !projectId || !churchId || (modes[0] === "--inspect-only" && apply) ||
    (modes[0] !== "--inspect-only" && !apply) ||
    (modes[0] !== "--inspect-only" && maxMemberArguments.length > 0) ||
    args.some((arg) => !allowedArguments.has(arg)) ||
    !Number.isSafeInteger(maxMembers) || maxMembers < 1 || maxMembers > 100_000) {
  console.error("Supply exactly one project, church, and operation; audit/backfill require --apply.");
  process.exitCode = 2;
} else if (projectId !== String(process.env.FIREBASE_PROJECT_ID || "").trim()) {
  console.error("--project-id must exactly match FIREBASE_PROJECT_ID in the operator environment.");
  process.exitCode = 2;
} else if (!secret) {
  console.error("Requires AUTH_VOLUNTEER_PORTAL_SECRET and configured Firestore.");
  process.exitCode = 1;
} else {
  let db;
  try {
    db = getFirebaseAdminRuntime()?.db;
    if (!db) throw new Error("FIRESTORE_UNAVAILABLE");
    const churchSnapshot = await db.collection("churches").doc(churchId).get();
    if (!churchSnapshot.exists || churchSnapshot.data()?.archivedAt) {
      throw new Error("CHURCH_NOT_FOUND_OR_ARCHIVED");
    }
    const index = createVolunteerContactIndex({ db, memberCollection: "teamRosterMembers", secret });
    const result = modes[0] === "--inspect-only"
      ? await index.inspectChurch(churchId, { maxMembers })
      : modes[0] === "--audit-only"
        ? await index.auditChurch(churchId)
        : await index.backfillChurch(churchId);
    console.log(JSON.stringify({ projectId, churchId, operation: modes[0], ...result }));
    if (!result.complete) process.exitCode = 1;
  } catch (error) {
    console.error("Contact-index operation failed:", error?.message === "CHURCH_NOT_FOUND_OR_ARCHIVED"
      ? "church ID was not found or is archived."
      : error?.message === "FIRESTORE_UNAVAILABLE"
        ? "Firestore is not configured."
        : error?.code || error?.name || "unknown error");
    process.exitCode = 1;
  } finally { await db?.terminate(); }
}
