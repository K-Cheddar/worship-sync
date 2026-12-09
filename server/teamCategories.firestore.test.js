process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";
process.env.NODE_ENV = "test";
process.env.AUTHZ_SHADOW_MODE = "false";
process.env.AUTHZ_GRANULAR_ENFORCEMENT = "true";
process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED = "false";

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const execFileAsync = promisify(execFile);
const {
  authHandlers,
  COLLECTIONS,
  setAuthReadObserverForServerTests,
  seedActiveHumanBearerForServerTests,
  setServerFirestoreForTests,
} = await import("../authService.js");
const { migrateLegacyPositionCategory } = await import("./teamCategoryMigration.js");
const { legacyTeamCategoryId, planLegacyTeamCategories } = await import("./teamCategories.js");

const emulatorEnabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorEnabled) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED=true but FIRESTORE_EMULATOR_HOST is missing.");
}

const projectId = "demo-worshipsync";
const createSession = () => ({
  destroyed: false,
  destroy(callback) { this.destroyed = true; callback?.(); },
});
const createReq = ({ params = {}, headers = {}, session = createSession(), body = {} } = {}) => ({
  params,
  headers,
  session,
  body,
});
const createRes = () => ({
  statusCode: 200,
  payload: null,
  status(code) { this.statusCode = code; return this; },
  setHeader() { return this; },
  json(payload) { this.payload = payload; return this; },
});

const withFirestore = async (task) => {
  const app = initializeApp({ projectId }, `team-categories-${Date.now()}-${Math.random()}`);
  const db = getFirestore(app);
  setServerFirestoreForTests(db);
  try {
    await task(db);
  } finally {
    setServerFirestoreForTests(null);
    await db.terminate();
    await deleteApp(app);
  }
};

const createContext = async ({ db, churchId, suffix, teamScopes }) => {
  const userId = `team-category-user-${suffix}`;
  const session = createSession();
  const seeded = await seedActiveHumanBearerForServerTests({
    req: createReq({ session }),
    userId,
    email: `team-category-${suffix}@example.test`,
    churchId,
    role: "member",
    appAccess: "none",
    permissions: { teams: "none", teamScopes },
  });
  await db.collection(COLLECTIONS.memberships).doc(seeded.membershipId).set({
    membershipId: seeded.membershipId,
    churchId,
    userId,
    role: "member",
    permissions: { teams: "none", teamScopes },
    permissionsRevision: 1,
    status: "active",
  });
  const me = createRes();
  await authHandlers.getAuthMe(createReq({
    session,
    headers: { authorization: `Bearer ${seeded.humanApiToken}` },
  }), me);
  assert.equal(me.statusCode, 200, JSON.stringify(me.payload));
  return {
    churchId,
    userId,
    membershipId: seeded.membershipId,
    session,
    headers: {
      authorization: `Bearer ${seeded.humanApiToken}`,
      "x-csrf-token": String(me.payload?.csrfToken || ""),
    },
  };
};

const callHandler = async (name, context, params = {}, body = {}) => {
  const response = createRes();
  await authHandlers[name](createReq({
    params: { churchId: context.churchId, ...params },
    headers: context.headers,
    session: context.session,
    body,
  }), response);
  return response;
};

const migrationCommand = async (args) => {
  let stdout;
  let commandExitCode = 0;
  try {
    ({ stdout } = await execFileAsync(process.execPath, [
      "scripts/migrate-team-categories.js",
      `--project=${projectId}`,
      ...args,
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        FIREBASE_PROJECT_ID: "",
        FIREBASE_ENVIRONMENT: "",
        TEAM_CATEGORY_STAGING_PROJECT_ID: "",
        GCLOUD_PROJECT: projectId,
      },
    }));
  } catch (error) {
    if (error.code !== 2 || !error.stdout) throw error;
    stdout = error.stdout;
    commandExitCode = error.code;
  }
  return { ...JSON.parse(stdout.trim()), commandExitCode };
};

test("category management checks current team authority and preserves position history", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const churchId = `category-church-${suffix}`;
    const otherChurchId = `category-other-church-${suffix}`;
    const teamA = `category-team-a-${suffix}`;
    const teamB = `category-team-b-${suffix}`;
    const otherTeam = `category-team-other-${suffix}`;
    const positionId = `category-position-${suffix}`;
    const otherChurchCategoryId = `category-cross-church-${suffix}`;
    const scheduleId = `category-schedule-${suffix}`;
    await Promise.all([
      db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, status: "active" }),
      db.collection(COLLECTIONS.churches).doc(otherChurchId).set({ churchId: otherChurchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamA).set({ teamId: teamA, churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamB).set({ teamId: teamB, churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(otherTeam).set({ teamId: otherTeam, churchId: otherChurchId, status: "active" }),
      db.collection(COLLECTIONS.teamCategories).doc(otherChurchCategoryId).set({
        categoryId: otherChurchCategoryId, churchId: otherChurchId, teamId: otherTeam,
        name: "Media", order: 0, status: "active", revision: 1,
      }),
      db.collection(COLLECTIONS.teamPositions).doc(positionId).set({
        positionId, churchId, teamId: teamA, name: "Camera", groupId: "Media", order: 0,
      }),
      db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).set({
        scheduleId, churchId, teamId: teamA,
        assignments: { occurrence: { [`${positionId}::0`]: "volunteer-1" } },
        occurrences: [{ occurrenceId: "occurrence", positionRequirements: [{ positionId, count: 1 }] }],
      }),
    ]);

    const manager = await createContext({
      db, churchId, suffix,
      teamScopes: { [teamA]: "edit", [teamB]: "edit" },
    });
    const limitedManager = await createContext({
      db, churchId, suffix: `${suffix}-limited`,
      teamScopes: { [teamA]: "edit" },
    });

    const createdA = await callHandler("createTeamCategory", manager, {}, { teamId: teamA, name: "Media" });
    const createdB = await callHandler("createTeamCategory", manager, {}, { teamId: teamB, name: "Media" });
    assert.equal(createdA.statusCode, 200, JSON.stringify(createdA.payload));
    assert.equal(createdB.statusCode, 200, JSON.stringify(createdB.payload));
    assert.notEqual(createdA.payload.category.categoryId, createdB.payload.category.categoryId);

    const deniedCreate = await callHandler("createTeamCategory", limitedManager, {}, { teamId: teamB, name: "Audio" });
    assert.equal(deniedCreate.statusCode, 403);

    const extraCategory = await callHandler("createTeamCategory", manager, {}, { teamId: teamA, name: "Audio" });
    assert.equal(extraCategory.statusCode, 200, JSON.stringify(extraCategory.payload));

    const bootstrapQueries = [];
    setAuthReadObserverForServerTests((event) => {
      if (event.type === "queryDocs") bootstrapQueries.push(event.collectionName);
    });
    const bootstrapStartedAt = performance.now();
    const bootstrap = createRes();
    try {
      await authHandlers.getTeamsBootstrap(createReq({
        params: { churchId },
        headers: manager.headers,
        session: manager.session,
      }), bootstrap);
    } finally {
      setAuthReadObserverForServerTests(null);
    }
    const bootstrapLatencyMs = performance.now() - bootstrapStartedAt;
    assert.equal(bootstrap.statusCode, 200, JSON.stringify(bootstrap.payload));
    assert.equal(bootstrapQueries.filter((name) => name === COLLECTIONS.teamCategories).length, 1);
    assert.equal(bootstrap.payload.teamCategories.length, 3);
    console.log(JSON.stringify({
      measurements: {
        teamBootstrap: {
          totalReadQueries: bootstrapQueries.length,
          categoryQueries: bootstrapQueries.filter((name) => name === COLLECTIONS.teamCategories).length,
          categoriesReturned: bootstrap.payload.data?.teamCategories?.length || bootstrap.payload.teamCategories?.length || 0,
          latencyMs: Math.round(bootstrapLatencyMs * 100) / 100,
        },
      },
    }));
    const stableId = createdA.payload.category.categoryId;
    const renamed = await callHandler("renameTeamCategory", manager, { categoryId: stableId }, {
      name: "Production", expectedRevision: createdA.payload.category.revision,
    });
    assert.equal(renamed.statusCode, 200, JSON.stringify(renamed.payload));
    assert.equal(renamed.payload.category.categoryId, stableId);
    assert.equal(renamed.payload.category.name, "Production");

    const assigned = await callHandler("assignTeamPositionCategory", manager, { positionId }, {
      categoryId: stableId, expectedCategoryId: null,
    });
    assert.equal(assigned.statusCode, 200, JSON.stringify(assigned.payload));
    assert.equal(assigned.payload.position.categoryId, stableId);
    assert.equal(assigned.payload.position.groupId, "Production");

    const crossTeamAssignment = await callHandler("assignTeamPositionCategory", manager, { positionId }, {
      categoryId: createdB.payload.category.categoryId, expectedCategoryId: stableId,
    });
    assert.equal(crossTeamAssignment.statusCode, 409);
    const crossChurchAssignment = await callHandler("assignTeamPositionCategory", manager, { positionId }, {
      categoryId: otherChurchCategoryId, expectedCategoryId: stableId,
    });
    assert.equal(crossChurchAssignment.statusCode, 409);
    const crossTeamMove = await callHandler("updateTeamPosition", manager, { positionId }, {
      name: "Camera", teamId: teamB,
    });
    assert.equal(crossTeamMove.statusCode, 409);

    const order = await callHandler("reorderTeamCategories", manager, {}, {
      teamId: teamA,
      categoryIds: [extraCategory.payload.category.categoryId, stableId],
      expectedRevisions: {
        [stableId]: renamed.payload.category.revision,
        [extraCategory.payload.category.categoryId]: extraCategory.payload.category.revision,
      },
    });
    assert.equal(order.statusCode, 200, JSON.stringify(order.payload));
    assert.equal(order.payload.categories[1].categoryId, stableId);
    assert.equal((await db.collection(COLLECTIONS.teamPositions).doc(positionId).get()).data().categoryId, stableId);

    const blockedArchive = await callHandler("archiveTeamCategory", manager, { categoryId: stableId }, {
      expectedRevision: order.payload.categories[1].revision,
    });
    assert.equal(blockedArchive.statusCode, 409);

    const archivedPosition = await callHandler("archiveTeamPosition", manager, { positionId });
    assert.equal(archivedPosition.statusCode, 200, JSON.stringify(archivedPosition.payload));
    const archivedCategory = await callHandler("archiveTeamCategory", manager, { categoryId: stableId }, {
      expectedRevision: order.payload.categories[1].revision,
    });
    assert.equal(archivedCategory.statusCode, 200, JSON.stringify(archivedCategory.payload));
    const categoryAudit = await db.collection(COLLECTIONS.securityEvents).where("churchId", "==", churchId).get();
    assert.equal(categoryAudit.docs.filter((document) => document.data().type === "team_position_category_changed").length, 1);
    assert.equal(categoryAudit.docs.filter((document) => document.data().type === "team_category_archived").length, 1);
    const blockedDelete = await callHandler("deleteTeamCategory", manager, { categoryId: stableId }, {
      expectedRevision: archivedCategory.payload.category.revision,
    });
    assert.equal(blockedDelete.statusCode, 409);

    const unassigned = await callHandler("assignTeamPositionCategory", manager, { positionId }, {
      categoryId: null, expectedCategoryId: stableId,
    });
    assert.equal(unassigned.statusCode, 200, JSON.stringify(unassigned.payload));
    assert.equal(unassigned.payload.position.groupId, null);
    const deleted = await callHandler("deleteTeamCategory", manager, { categoryId: stableId }, {
      expectedRevision: archivedCategory.payload.category.revision,
    });
    assert.equal(deleted.statusCode, 200, JSON.stringify(deleted.payload));
    const schedule = (await db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).get()).data();
    assert.equal(schedule.assignments.occurrence[`${positionId}::0`], "volunteer-1");
    assert.equal(schedule.occurrences[0].positionRequirements[0].positionId, positionId);
  });
});

test("category mutations recheck membership authority in the Firestore transaction", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const churchId = `category-race-church-${suffix}`;
    const teamId = `category-race-team-${suffix}`;
    await Promise.all([
      db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamId).set({ teamId, churchId, status: "active" }),
    ]);
    const manager = await createContext({ db, churchId, suffix, teamScopes: { [teamId]: "edit" } });
    let enteredResolve;
    let releaseResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    const release = new Promise((resolve) => { releaseResolve = resolve; });
    let paused = false;
    const instrumentedDb = new Proxy(db, {
      get(target, property) {
        if (property === "runTransaction") {
          return (callback, options) => target.runTransaction((transaction) => callback({
            get: async (reference) => {
              if (!paused && reference.path === `${COLLECTIONS.memberships}/${manager.membershipId}`) {
                paused = true;
                enteredResolve();
                await release;
              }
              return transaction.get(reference);
            },
            update: (...args) => transaction.update(...args),
            create: (...args) => transaction.create(...args),
            set: (...args) => transaction.set(...args),
            delete: (...args) => transaction.delete(...args),
          }), options);
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    setServerFirestoreForTests(instrumentedDb);
    const pending = callHandler("createTeamCategory", manager, {}, { teamId, name: "Media" });
    await entered;
    await db.collection(COLLECTIONS.memberships).doc(manager.membershipId).update({
      permissions: { teams: "none", teamScopes: {} },
      permissionsRevision: 2,
    });
    releaseResolve();
    const denied = await pending;
    setServerFirestoreForTests(db);
    assert.equal(denied.statusCode, 403, JSON.stringify(denied.payload));
    const categories = await db.collection(COLLECTIONS.teamCategories).where("churchId", "==", churchId).get();
    assert.equal(categories.size, 0);
  });
});

test("legacy category migration is dry-run safe, resumable, idempotent, and team scoped", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const churchId = `category-migrate-church-${suffix}`;
    const teamA = `category-migrate-a-${suffix}`;
    const teamB = `category-migrate-b-${suffix}`;
    const teamC = `category-migrate-c-${suffix}`;
    const positions = [
      { id: "position-a", teamId: teamA, groupId: "Audio", order: 1 },
      { id: "position-b", teamId: teamA, groupId: " audio ", order: 2 },
      { id: "position-c", teamId: teamA, groupId: "", order: 3 },
      { id: "position-d", teamId: teamA, groupId: "Audio", order: 4 },
      { id: "position-e", teamId: teamB, groupId: "Audio", order: 1 },
      { id: "position-f-audio", teamId: teamC, groupId: "Audio", order: 2 },
      { id: "position-g-video", teamId: teamC, groupId: "Video", order: 0 },
    ];
    await Promise.all([
      db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamA).set({ teamId: teamA, churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamB).set({ teamId: teamB, churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamC).set({ teamId: teamC, churchId, status: "active" }),
      ...positions.map((position) => db.collection(COLLECTIONS.teamPositions).doc(position.id).set({
        positionId: position.id,
        churchId,
        teamId: position.teamId,
        groupId: position.groupId,
        order: position.order,
        name: position.id,
      })),
    ]);

    const dryRun = await migrationCommand([`--church=${churchId}`, "--dry-run"]);
    assert.equal(dryRun.mode, "dry-run");
    assert.equal(dryRun.commandExitCode, 2);
    assert.equal(dryRun.unresolvedReviewItems, 1);
    assert.equal(dryRun.dryRunWrites, 0);
    assert.equal(dryRun.transactionWrites, 0);
    assert.equal((await db.collection(COLLECTIONS.teamCategories).where("churchId", "==", churchId).get()).size, 0);

    const firstBatch = await migrationCommand([`--church=${churchId}`, "--apply", "--limit=2", "--page-size=1"]);
    assert.equal(firstBatch.commandExitCode, 2);
    assert.equal(firstBatch.unresolvedReviewItems, 1);
    assert.equal(firstBatch.selectedPositions, 2);
    assert.equal(firstBatch.transactionCount, 2);
    assert.equal(firstBatch.transactionWrites, 4);
    assert.equal(firstBatch.transactionReadDocuments, 8);
    assert.equal(firstBatch.nextAfterId, "position-b");
    assert.equal(firstBatch.teams.find((team) => team.teamId === teamA).ambiguous.length, 1);

    const resumed = await migrationCommand([`--church=${churchId}`, "--apply", "--after=position-b", "--limit=3", "--page-size=2"]);
    assert.equal(resumed.selectedPositions, 3);
    assert.equal(resumed.transactionCount, 2);
    assert.equal(resumed.teams.find((team) => team.teamId === teamA).unassigned, 1);

    const outOfOrderBatch = await migrationCommand([`--church=${churchId}`, `--team=${teamC}`, "--apply", "--limit=1"]);
    assert.equal(outOfOrderBatch.transactionCount, 1);
    const categoryAudioId = legacyTeamCategoryId({ churchId, teamId: teamC, groupId: "Audio" });
    assert.equal((await db.collection(COLLECTIONS.teamCategories).doc(categoryAudioId).get()).data().order, 1);
    const outOfOrderResume = await migrationCommand([
      `--church=${churchId}`, `--team=${teamC}`, "--apply", "--after=position-f-audio", "--limit=2",
    ]);
    assert.equal(outOfOrderResume.transactionCount, 1);
    const categoryVideoId = legacyTeamCategoryId({ churchId, teamId: teamC, groupId: "Video" });
    assert.equal((await db.collection(COLLECTIONS.teamCategories).doc(categoryVideoId).get()).data().order, 0);

    const rerun = await migrationCommand([`--church=${churchId}`, "--apply", "--limit=500"]);
    assert.equal(rerun.transactionCount, 0);
    assert.equal(rerun.transactionWrites, 0);
    assert.deepEqual(rerun.verificationFailures, []);

    const categorySnapshot = await db.collection(COLLECTIONS.teamCategories).where("churchId", "==", churchId).get();
    assert.equal(categorySnapshot.size, 5);
    const categories = categorySnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const variants = categories.filter((category) => category.teamId === teamA);
    assert.equal(new Set(variants.map((category) => category.categoryId)).size, 2);
    assert.ok(variants.every((category) => category.reviewRequired === true));
    assert.equal(categories.filter((category) => category.teamId === teamB)[0].categoryId,
      legacyTeamCategoryId({ churchId, teamId: teamB, groupId: "Audio" }));
    assert.deepEqual(categories.filter((category) => category.teamId === teamC)
      .map((category) => [category.legacyGroupId, category.order]).sort((a, b) => a[0].localeCompare(b[0])), [
      ["Audio", 1],
      ["Video", 0],
    ]);
    const unassigned = (await db.collection(COLLECTIONS.teamPositions).doc("position-c").get()).data();
    assert.equal(unassigned.categoryId, undefined);
    assert.equal((await db.collection(COLLECTIONS.teamPositions).doc("position-a").get()).data().positionId, "position-a");
  });
});

test("migration reports concurrent legacy-label changes without overwriting them", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const churchId = `category-race-migration-church-${suffix}`;
    const teamId = `category-race-migration-team-${suffix}`;
    const positionId = `category-race-migration-position-${suffix}`;
    const categoryId = legacyTeamCategoryId({ churchId, teamId, groupId: "Video" });
    await Promise.all([
      db.collection(COLLECTIONS.churches).doc(churchId).set({ churchId, status: "active" }),
      db.collection(COLLECTIONS.teams).doc(teamId).set({ teamId, churchId, status: "active" }),
      db.collection(COLLECTIONS.teamPositions).doc(positionId).set({
        positionId, churchId, teamId, groupId: "Video", order: 0,
      }),
    ]);
    const candidate = { id: positionId, positionId, churchId, teamId, groupId: "Video", order: 0 };
    const plannedCategory = planLegacyTeamCategories({ churchId, teamId, positions: [candidate] }).categoriesToCreate[0];
    let enteredResolve;
    let releaseResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    const release = new Promise((resolve) => { releaseResolve = resolve; });
    let paused = false;
    const racingDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((transaction) => callback({
        get: async (reference) => {
          if (!paused && reference.path === `${COLLECTIONS.teamPositions}/${positionId}`) {
            paused = true;
            enteredResolve();
            await release;
          }
          return transaction.get(reference);
        },
        update: (...args) => transaction.update(...args),
        create: (...args) => transaction.create(...args),
        set: (...args) => transaction.set(...args),
        delete: (...args) => transaction.delete(...args),
      }), options),
    };
    const migration = migrateLegacyPositionCategory({
      db: racingDb, churchId, teamId, candidate, plannedCategory,
    });
    await entered;
    await db.collection(COLLECTIONS.teamPositions).doc(positionId).update({ groupId: "Video Crew" });
    releaseResolve();
    const result = await migration;
    assert.equal(result.status, "conflict");
    assert.equal(result.reason, "legacy-label-changed");
    assert.ok(result.readDocuments >= 4);
    assert.equal((await db.collection(COLLECTIONS.teamPositions).doc(positionId).get()).data().groupId, "Video Crew");
    assert.equal((await db.collection(COLLECTIONS.teamCategories).doc(categoryId).get()).exists, false);
  });
});

test("legacy migration planning reports normalized variants and malformed ownership", () => {
  const churchId = "church";
  const teamId = "team";
  const plan = planLegacyTeamCategories({
    churchId,
    teamId,
    positions: [
      { id: "one", positionId: "one", churchId, teamId, groupId: "Media" },
      { id: "two", positionId: "two", churchId, teamId, groupId: " media " },
      { id: "empty", positionId: "empty", churchId, teamId, groupId: "  " },
      { id: "bad", positionId: "bad", churchId: "other", teamId, groupId: "Media" },
      { id: "too-long", positionId: "too-long", churchId, teamId, groupId: "x".repeat(121) },
    ],
  });
  assert.equal(plan.categoriesToCreate.length, 2);
  assert.ok(plan.categoriesToCreate.every((category) => category.reviewRequired));
  assert.equal(plan.ambiguous.length, 1);
  assert.deepEqual(plan.unassigned, ["empty"]);
  assert.equal(plan.malformed.length, 2);
});
