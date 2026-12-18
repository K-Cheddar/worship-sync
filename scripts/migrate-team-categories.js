import "dotenv/config";
import { getApps, initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminRuntime } from "../server/firebaseAdminRuntime.js";
import { planLegacyTeamCategories } from "../server/teamCategories.js";
import { migrateLegacyPositionCategory } from "../server/teamCategoryMigration.js";

const args = process.argv.slice(2);
const hasFlag = (flag) => args.includes(flag);
const argValue = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) || "";
const churchId = argValue("--church");
const teamId = argValue("--team");
const afterId = argValue("--after");
const limit = Number(argValue("--limit") || 500);
const pageSize = Number(argValue("--page-size") || 200);
const projectId = argValue("--project") || process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || "demo-worshipsync";
const apply = hasFlag("--apply");
const dryRun = !apply;

if (hasFlag("--help")) {
  console.log([
    "Migrate one church's legacy position groups to stable team categories.",
    "Usage: node scripts/migrate-team-categories.js --church=<id> [--team=<id>] [--dry-run]",
    "       node scripts/migrate-team-categories.js --church=<id> [--team=<id>] --apply [--after=<position-id>] [--limit=500] [--page-size=200]",
    "Dry-run is the default. --after resumes after a position document ID; category IDs are deterministic.",
    "Remote execution requires an explicitly labeled staging project. Production project IDs are rejected.",
  ].join("\n"));
  process.exit(0);
}

if (apply && hasFlag("--dry-run")) throw new Error("Use either --apply or --dry-run, not both.");

if (!/^[A-Za-z0-9_-]{1,128}$/.test(churchId) || (teamId && !/^[A-Za-z0-9_-]{1,128}$/.test(teamId))) {
  throw new Error("Provide one explicit --church ID and an optional valid --team ID.");
}
if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 ||
    !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500) {
  throw new Error("--limit and --page-size must be between 1 and 500.");
}
if (afterId && !/^[A-Za-z0-9_-]{1,160}$/.test(afterId)) throw new Error("--after must be a position document ID.");
if (/prod|production/i.test(projectId)) throw new Error("Production project IDs are not supported by this migration.");

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const staging = process.env.FIREBASE_ENVIRONMENT === "staging" &&
  process.env.TEAM_CATEGORY_STAGING_PROJECT_ID === projectId &&
  process.env.FIREBASE_PROJECT_ID === projectId;
if (!emulatorHost && !staging) {
  throw new Error("This migration only runs against the Firestore emulator or an explicitly configured staging project.");
}

let db;
let firebaseApp;
if (emulatorHost) {
  firebaseApp = getApps()[0] || initializeApp({ projectId }, `team-categories-${process.pid}`);
  db = getFirestore(firebaseApp);
} else {
  const runtime = getFirebaseAdminRuntime();
  if (!runtime?.db) throw new Error("Staging Firestore credentials are unavailable.");
  db = runtime.db;
}

const collection = (name) => db.collection(name);
const pageAll = async (query, { cursor = "", maxRows = 10000 } = {}) => {
  const rows = [];
  let lastId = cursor;
  while (true) {
    let pageQuery = query.orderBy(FieldPath.documentId()).limit(pageSize);
    if (lastId) pageQuery = pageQuery.startAfter(lastId);
    const page = await pageQuery.get();
    rows.push(...page.docs.map((doc) => ({ ...doc.data(), id: doc.id })));
    if (rows.length > maxRows) throw new Error(`Church scope exceeds the ${maxRows} row safety limit.`);
    if (page.size < pageSize) break;
    lastId = page.docs.at(-1).id;
  }
  return rows;
};

const churchSnapshot = await collection("churches").doc(churchId).get();
if (!churchSnapshot.exists || churchSnapshot.data().status !== "active") throw new Error("Church is missing or inactive.");
const teamQuery = collection("teams").where("churchId", "==", churchId);
const teams = (await pageAll(teamQuery, { maxRows: 2000 }))
  .filter((team) => !team.archivedAt && (!teamId || team.teamId === teamId));
if (teamId && !teams.some((team) => team.teamId === teamId)) throw new Error("The requested active team does not belong to this church.");

const allPositions = await pageAll(collection("teamPositions").where("churchId", "==", churchId));
const allCategories = await pageAll(collection("teamCategories").where("churchId", "==", churchId), { maxRows: 20000 });
const eligibleTeams = new Set(teams.map((team) => team.teamId));
const scopedPositions = allPositions.filter((position) => eligibleTeams.has(position.teamId));
const processPositions = scopedPositions
  .filter((position) => !afterId || position.id > afterId)
  .slice(0, limit);
const moreRemain = scopedPositions.some((position) =>
  (!afterId || position.id > afterId) && position.id > (processPositions.at(-1)?.id || ""),
);

const results = [];
let transactionCount = 0;
let transactionWrites = 0;
let transactionConflicts = 0;
let preflightConflicts = 0;
let transactionReadDocuments = 0;

for (const team of teams) {
  const teamPositions = scopedPositions.filter((position) => position.teamId === team.teamId);
  const teamCategories = allCategories.filter((category) => category.teamId === team.teamId);
  const plan = planLegacyTeamCategories({
    churchId,
    teamId: team.teamId,
    positions: teamPositions,
    categories: teamCategories,
  });
  const byPositionId = new Map(plan.categoriesToCreate.flatMap((category) =>
    category.positionIds.map((id) => [id, category]),
  ));
  const conflictingCategoryIds = new Set(plan.conflicts.map((conflict) => conflict.categoryId));
  const selected = processPositions.filter((position) => position.teamId === team.teamId);
  const report = {
    teamId: team.teamId,
    categoriesPlanned: plan.categoriesToCreate.map(({ positionIds, ...category }) => category),
    ambiguous: plan.ambiguous,
    malformed: plan.malformed,
    deterministicIdConflicts: plan.conflicts,
    unresolvedReviewItems: plan.ambiguous.length + plan.malformed.length,
    alreadyAssigned: plan.alreadyAssigned.length,
    unassigned: plan.unassigned.length,
    eligiblePositions: selected.length,
    migrated: 0,
    unchanged: 0,
    conflicts: [],
  };

  for (const candidate of selected) {
    if (candidate.categoryId != null) {
      report.unchanged += 1;
      continue;
    }
    const plannedCategory = byPositionId.get(candidate.id);
    if (!plannedCategory) {
      report.unchanged += 1;
      continue;
    }
    if (conflictingCategoryIds.has(plannedCategory.categoryId)) {
      preflightConflicts += 1;
      report.conflicts.push({ positionId: candidate.id, reason: "deterministic-category-id-collision" });
      continue;
    }
    if (dryRun) {
      report.migrated += 1;
      continue;
    }

    transactionCount += 1;
    const result = await migrateLegacyPositionCategory({
      db,
      churchId,
      teamId: team.teamId,
      candidate,
      plannedCategory,
    });
    transactionReadDocuments += result.readDocuments;
    if (result.status === "migrated") {
      report.migrated += 1;
      transactionWrites += result.writes;
    }
    else if (result.status === "unchanged") report.unchanged += 1;
    else {
      transactionConflicts += 1;
      report.conflicts.push({ positionId: candidate.id, reason: result.reason });
    }
  }
  results.push(report);
}

const verification = [];
if (apply) {
  const verifyPositions = await pageAll(collection("teamPositions").where("churchId", "==", churchId));
  const verifyCategories = await pageAll(collection("teamCategories").where("churchId", "==", churchId), { maxRows: 20000 });
  const verifyPositionById = new Map(verifyPositions.map((position) => [position.id, position]));
  const categoryById = new Map(verifyCategories.map((category) => [category.id, category]));
  for (const position of processPositions) {
    const current = verifyPositionById.get(position.id);
    if (!current || current.categoryId == null) continue;
    const category = categoryById.get(current.categoryId);
    if (!category || category.churchId !== churchId || category.teamId !== current.teamId ||
        (category.categoryId && category.categoryId !== category.id)) {
      verification.push({ positionId: current.id, result: "invalid-category-reference" });
    }
  }
}

console.log(JSON.stringify({
  mode: dryRun ? "dry-run" : "apply",
  churchId,
  teamId: teamId || null,
  afterId: afterId || null,
  nextAfterId: moreRemain ? processPositions.at(-1)?.id || afterId || null : null,
  scannedChurchPositions: allPositions.length,
  scannedChurchCategories: allCategories.length,
  selectedPositions: processPositions.length,
  transactionCount,
  transactionWrites,
  transactionReadDocuments,
  transactionConflicts,
  preflightConflicts,
  verificationFailures: verification,
  unresolvedReviewItems: results.reduce((total, report) => total + report.unresolvedReviewItems, 0),
  teams: results,
  dryRunWrites: dryRun ? 0 : undefined,
}, null, 2));

if (verification.length || transactionConflicts || preflightConflicts ||
    results.some((report) => report.unresolvedReviewItems > 0)) process.exitCode = 2;
await db.terminate();
if (firebaseApp) await firebaseApp.delete();
