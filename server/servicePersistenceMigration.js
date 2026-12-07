import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const SERVICE_DEFINITION_FIELDS = [
  "id", "name", "timerType", "reccurence", "time", "dateTimeISO",
  "dayOfWeek", "daysOfWeek", "startDateISO", "endDateISO", "ordinal",
  "weekday", "archivedAt", "createdAt",
];
export const SERVICE_PLANNING_FIELDS = [
  "positionRequirements", "defaultPlanTemplateId",
  "planningCenterServiceTypeId", "serviceGroupId",
];
export const SERVICE_RUNTIME_APPEARANCE_FIELDS = [
  "color", "background", "position", "nameFontSize", "timeFontSize",
  "shouldShowName",
];
export const SERVICE_RUNTIME_FIELDS = [
  ...SERVICE_RUNTIME_APPEARANCE_FIELDS, "overrideDateTimeISO",
];
const ALL_FIELDS = new Set([
  ...SERVICE_DEFINITION_FIELDS, ...SERVICE_PLANNING_FIELDS,
  ...SERVICE_RUNTIME_FIELDS, "updatedAt",
]);
const RECURRENCES = new Set(["one_time", "weekly", "multi_weekly", "monthly"]);
const INVALID_RTDB_KEY = /[.#$\[\]/\u0000-\u001f]/;

const objectRecord = (value) => value && typeof value === "object" && !Array.isArray(value);
const copyPresent = (source, fields) => Object.fromEntries(fields.flatMap((field) =>
  source[field] === undefined || source[field] === null ? [] : [[field, source[field]]],
));
const sourceRows = (value) => {
  if (value == null) return [];
  if (Array.isArray(value)) return value.map((entry, index) => ({ key: String(index), entry }));
  if (!objectRecord(value)) return [{ key: "<root>", entry: value }];
  if (Array.isArray(value.list)) return value.list.map((entry, index) => ({ key: String(index), entry }));
  return Object.entries(value).map(([key, entry]) => ({ key, entry }));
};
const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!objectRecord(value)) return value ?? null;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) =>
    left.localeCompare(right),
  ).map(([key, entry]) => [key, canonicalize(entry)]));
};
const sourceFingerprint = (value) => createHash("sha256")
  .update(JSON.stringify(sourceRows(value).map(({ key, entry }) => ({
    key,
    entry: canonicalize(entry),
  })).sort((left, right) => left.key.localeCompare(right.key))))
  .digest("hex");

export const analyzeServicePersistenceMigration = (legacyValue, migrationTimestamp) => {
  const definitions = {};
  const planningDetails = {};
  const runtime = {};
  const errors = [];
  const seenIds = new Set();
  const timestamp = migrationTimestamp || new Date(0).toISOString();

  for (const { key, entry } of sourceRows(legacyValue)) {
    if (!objectRecord(entry)) {
      errors.push({ key, reason: "Service row is not an object." });
      continue;
    }
    const serviceId = entry.id;
    if (typeof serviceId !== "string" || !serviceId.trim() || INVALID_RTDB_KEY.test(serviceId)) {
      errors.push({ key, reason: "Service ID is missing or cannot be used as an RTDB key." });
      continue;
    }
    if (seenIds.has(serviceId)) {
      errors.push({ key, serviceId, reason: "Duplicate service ID." });
      continue;
    }
    seenIds.add(serviceId);
    if (typeof entry.name !== "string" || !entry.name.trim()) {
      errors.push({ key, serviceId, reason: "Service name is missing." });
      continue;
    }
    if (!RECURRENCES.has(entry.reccurence)) {
      errors.push({ key, serviceId, reason: "Service recurrence is missing or unsupported." });
      continue;
    }
    const unknownFields = Object.keys(entry).filter((field) => !ALL_FIELDS.has(field));
    if (unknownFields.length) {
      errors.push({ key, serviceId, reason: `Unclassified fields: ${unknownFields.join(", ")}.` });
      continue;
    }
    if (entry.overrideDateTimeISO != null &&
      (typeof entry.overrideDateTimeISO !== "string" || !Number.isFinite(Date.parse(entry.overrideDateTimeISO)))) {
      errors.push({ key, serviceId, reason: "Live override is not a valid date string." });
      continue;
    }

    const updatedAt = entry.updatedAt || entry.createdAt || timestamp;
    definitions[serviceId] = {
      ...copyPresent(entry, SERVICE_DEFINITION_FIELDS),
      id: serviceId,
      timerType: entry.timerType || "countdown",
      revision: 1,
      generation: 1,
      updatedAt,
    };
    planningDetails[serviceId] = {
      ...copyPresent(entry, SERVICE_PLANNING_FIELDS),
      id: serviceId,
      revision: 1,
      updatedAt,
    };

    const appearance = copyPresent(entry, SERVICE_RUNTIME_APPEARANCE_FIELDS);
    if (Object.keys(appearance).length || typeof entry.overrideDateTimeISO === "string") {
      runtime[serviceId] = {
        serviceId,
        revision: 1,
        updatedAt,
        ...(Object.keys(appearance).length ? { appearance } : {}),
        timing: {
          ...(typeof entry.overrideDateTimeISO === "string"
            ? { overrideDateTimeISO: entry.overrideDateTimeISO }
            : {}),
          definitionGeneration: 1,
        },
      };
    }
  }

  const hash = sourceFingerprint(legacyValue);
  return {
    sourceHash: hash,
    migrationId: `service-v1-${hash.slice(0, 20)}`,
    count: Object.keys(definitions).length,
    definitions,
    planningDetails,
    runtime,
    errors,
  };
};

const churchDataPath = (churchId, ...segments) =>
  `churches/${churchId}/data/${segments.join("/")}`;
const runAdminTransaction = (database, path, update) =>
  database.ref(path).transaction(update, undefined, false);

const ensureRecord = async (database, path, desired) => {
  let conflict;
  let created = false;
  const result = await runAdminTransaction(database, path, (current) => {
    if (current == null) {
      created = true;
      return desired;
    }
    if (isDeepStrictEqual(current, desired)) return current;
    conflict = current;
    return;
  });
  const actual = result.snapshot.val();
  if (!isDeepStrictEqual(actual, desired)) {
    throw new Error(`Migration conflict at ${path}: destination differs from the expected legacy conversion.`);
  }
  return conflict ? "already-migrated" : created && result.committed ? "written" : "already-migrated";
};

const ensureMigrationState = async (database, path, wanted) => {
  const result = await runAdminTransaction(database, path, (current) => {
    if (current == null) return wanted;
    if (current.migrationId === wanted.migrationId && current.sourceHash === wanted.sourceHash &&
      ["in-progress", "complete"].includes(current.status)) return current;
    return;
  });
  const current = result.snapshot.val();
  if (!current || current.migrationId !== wanted.migrationId || current.sourceHash !== wanted.sourceHash ||
    !["in-progress", "complete"].includes(current.status)) {
    throw new Error(`A different service migration is already recorded. Inspect it before proceeding (${JSON.stringify({ current, migrationId: wanted.migrationId, sourceHash: wanted.sourceHash })}).`);
  }
  return current;
};

export const migrateServicePersistence = async ({
  database,
  churchId,
  dryRun = true,
  resume = false,
  now = () => new Date().toISOString(),
}) => {
  if (typeof churchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(churchId)) {
    throw new Error("Provide an explicit valid church ID.");
  }
  if (!database) throw new Error("Firebase Admin Realtime Database is not configured.");

  const basePath = churchDataPath(churchId);
  const [legacySnapshot, markerSnapshot, oldStateSnapshot] = await Promise.all([
    database.ref(`${basePath}/services`).get(),
    database.ref(`${basePath}/servicePersistence/protocolVersion`).get(),
    database.ref(`${basePath}/servicePersistence/migrationState`).get(),
  ]);
  const legacyValue = legacySnapshot.val();
  if (markerSnapshot.val() === 1) {
    const state = oldStateSnapshot.val();
    if (!state || !/^[a-f0-9]{64}$/.test(state.sourceHash || "") ||
      state.migrationId !== `service-v1-${state.sourceHash.slice(0, 20)}` ||
      !["in-progress", "complete"].includes(state.status)) {
      throw new Error("Protocol v1 is active, but its migration record is missing or inconsistent. Preserve the split data and investigate before further actions.");
    }
    // The marker is committed only after the migration verifies parity. From
    // that point forward, split records are authoritative and may legitimately
    // differ from the immutable legacy snapshot. Do not reapply or compare the
    // stale source when reporting an already-enabled church.
    // A dry run is strictly read-only, including the interrupted completion
    // state after protocol v1 has already become authoritative.
    if (state.status === "in-progress" && !dryRun) {
      const statePath = `${basePath}/servicePersistence/migrationState`;
      const completion = await runAdminTransaction(database, statePath, (current) => {
        if (current?.migrationId !== state.migrationId || current?.sourceHash !== state.sourceHash) return;
        if (current.status === "complete") return current;
        if (current.status === "in-progress") return { ...current, status: "complete", completedAt: now() };
        return;
      });
      if (completion.snapshot.val()?.status !== "complete") {
        throw new Error("Protocol v1 is active, but migration completion state changed. Preserve split data and investigate before further actions.");
      }
    }
    return {
      status: "already-enabled",
      churchId,
      dryRun,
      count: state.serviceCount,
      migrationId: state.migrationId,
      parityVerified: true,
    };
  }
  const plan = analyzeServicePersistenceMigration(legacyValue, now());
  if (plan.errors.length) {
    return { status: "blocked", churchId, dryRun, count: plan.count, errors: plan.errors };
  }
  if (dryRun) {
    return {
      status: "dry-run",
      churchId,
      count: plan.count,
      runtimeRecords: Object.keys(plan.runtime).length,
      estimatedWrites: plan.count * 2 + Object.keys(plan.runtime).length + 1,
      sourceHash: plan.sourceHash,
      errors: [],
    };
  }

  const oldState = oldStateSnapshot.val();
  if (oldState?.status === "in-progress" && !resume) {
    throw new Error("An interrupted migration exists. Review its report and use --resume to continue.");
  }
  const startedAt = oldState?.sourceHash === plan.sourceHash ? oldState.startedAt : now();
  const statePath = `${basePath}/servicePersistence/migrationState`;
  const migrationState = await ensureMigrationState(database, statePath, {
    migrationId: plan.migrationId,
    sourceHash: plan.sourceHash,
    serviceCount: plan.count,
    status: "in-progress",
    startedAt,
  });
  const stablePlan = analyzeServicePersistenceMigration(legacyValue, migrationState.startedAt);

  const results = [];
  for (const serviceId of Object.keys(stablePlan.definitions).sort()) {
    const def = stablePlan.definitions[serviceId];
    const details = stablePlan.planningDetails[serviceId];
    results.push(await ensureRecord(database, churchDataPath(churchId, "serviceDefinitions", serviceId), def));
    results.push(await ensureRecord(database, churchDataPath(churchId, "servicePlanningDetails", serviceId), details));
    const runtimeRecord = stablePlan.runtime[serviceId];
    if (runtimeRecord) {
      results.push(await ensureRecord(database, churchDataPath(churchId, "serviceRuntime", serviceId), runtimeRecord));
    }
  }

  const [latestLegacy, latestDefinitions, latestDetails, latestRuntime, latestMarker] = await Promise.all([
    database.ref(`${basePath}/services`).get(),
    database.ref(`${basePath}/serviceDefinitions`).get(),
    database.ref(`${basePath}/servicePlanningDetails`).get(),
    database.ref(`${basePath}/serviceRuntime`).get(),
    database.ref(`${basePath}/servicePersistence/protocolVersion`).get(),
  ]);
  if (sourceFingerprint(latestLegacy.val()) !== plan.sourceHash) {
    throw new Error("Legacy services changed during migration. Cutover was not enabled; review and rerun after resolving the concurrent edit.");
  }
  const expected = analyzeServicePersistenceMigration(latestLegacy.val(), migrationState.startedAt);
  const expectedIds = Object.keys(expected.definitions).sort();
  const definitions = latestDefinitions.val() || {};
  const details = latestDetails.val() || {};
  const runtime = latestRuntime.val() || {};
  if (!isDeepStrictEqual(Object.keys(definitions).sort(), expectedIds) ||
    !isDeepStrictEqual(Object.keys(details).sort(), expectedIds) ||
    !isDeepStrictEqual(Object.keys(runtime).sort(), Object.keys(expected.runtime).sort())) {
    throw new Error("Target collections contain records outside the legacy migration source. Inspect them before cutover.");
  }
  for (const serviceId of Object.keys(expected.definitions)) {
    if (!isDeepStrictEqual(definitions[serviceId], expected.definitions[serviceId]) ||
      !isDeepStrictEqual(details[serviceId], expected.planningDetails[serviceId]) ||
      (expected.runtime[serviceId] && !isDeepStrictEqual(runtime[serviceId], expected.runtime[serviceId]))) {
      throw new Error(`Migrated parity verification failed for service ${serviceId}.`);
    }
  }
  const currentMarker = latestMarker.val();
  if (currentMarker == null) {
    const cutover = await runAdminTransaction(database, `${basePath}/servicePersistence/protocolVersion`, (current) => {
      if (current == null) return 1;
      if (current === 1) return;
      return;
    });
    if (cutover.snapshot.val() !== 1) throw new Error("Service protocol marker changed before cutover.");
  } else if (currentMarker !== 1) {
    throw new Error("Service protocol marker contains an unsupported value.");
  }
  const stateBeforeComplete = (await database.ref(statePath).get()).val();
  if (stateBeforeComplete?.migrationId !== plan.migrationId || stateBeforeComplete?.sourceHash !== plan.sourceHash) {
    throw new Error("Protocol v1 is enabled, but the migration state changed before completion was recorded.");
  }
  await database.ref(statePath).update({ status: "complete", completedAt: now() });
  const completedState = (await database.ref(statePath).get()).val();
  if (completedState?.migrationId !== plan.migrationId || completedState?.sourceHash !== plan.sourceHash ||
    completedState?.status !== "complete") {
    throw new Error("Protocol v1 is enabled, but migration completion state could not be committed. Verify targets before further actions.");
  }

  return {
    status: "complete",
    churchId,
    count: plan.count,
    runtimeRecords: Object.keys(plan.runtime).length,
    migrationId: plan.migrationId,
    sourceHash: plan.sourceHash,
    recordsWritten: results.filter((result) => result === "written").length,
    recordsAlreadyMigrated: results.filter((result) => result === "already-migrated").length,
    protocolVersion: 1,
  };
};

export const releasePreCutoverServiceMigrationLock = async ({ database, churchId }) => {
  const basePath = churchDataPath(churchId);
  const marker = (await database.ref(`${basePath}/servicePersistence/protocolVersion`).get()).val();
  if (marker === 1) throw new Error("The v1 protocol is active; the legacy migration lock cannot be released.");
  const statePath = `${basePath}/servicePersistence/migrationState`;
  const state = (await database.ref(statePath).get()).val();
  if (state?.status !== "in-progress") {
    throw new Error("There is no in-progress pre-cutover migration to release.");
  }
  const legacy = (await database.ref(`${basePath}/services`).get()).val();
  const plan = analyzeServicePersistenceMigration(legacy, state.startedAt);
  if (plan.sourceHash !== state.sourceHash || plan.migrationId !== state.migrationId) {
    throw new Error("Legacy source changed during the migration. Preserve the lock and investigate before rollback.");
  }
  const expectedIds = Object.keys(plan.definitions).sort();
  const [definitions, details, runtime] = await Promise.all([
    database.ref(`${basePath}/serviceDefinitions`).get(),
    database.ref(`${basePath}/servicePlanningDetails`).get(),
    database.ref(`${basePath}/serviceRuntime`).get(),
  ]);
  const definitionRecords = definitions.val() || {};
  const detailRecords = details.val() || {};
  const runtimeRecords = runtime.val() || {};
  const runtimeIds = Object.keys(plan.runtime);
  const hasOnlyExpectedIds = (records, allowedIds) =>
    Object.keys(records).every((serviceId) => allowedIds.includes(serviceId));
  if (!hasOnlyExpectedIds(definitionRecords, expectedIds) ||
    !hasOnlyExpectedIds(detailRecords, expectedIds) ||
    !hasOnlyExpectedIds(runtimeRecords, runtimeIds)) {
    throw new Error("Target collections contain records outside this migration. Preserve the lock and investigate before rollback.");
  }
  for (const serviceId of expectedIds) {
    const records = [
      [`${basePath}/serviceDefinitions/${serviceId}`, plan.definitions[serviceId]],
      [`${basePath}/servicePlanningDetails/${serviceId}`, plan.planningDetails[serviceId]],
      ...(plan.runtime[serviceId]
        ? [[`${basePath}/serviceRuntime/${serviceId}`, plan.runtime[serviceId]]]
        : []),
    ];
    for (const [path, expected] of records) {
      let changed = false;
      const result = await runAdminTransaction(database, path, (current) => {
        if (current == null) return current;
        if (isDeepStrictEqual(current, expected)) return null;
        changed = true;
        return current;
      });
      if (changed || (result.snapshot.val() != null &&
        !isDeepStrictEqual(result.snapshot.val(), expected))) {
        throw new Error(`A migration target changed at ${path}. Preserve the lock and investigate before rollback.`);
      }
    }
  }
  await runAdminTransaction(database, `${basePath}/servicePersistence/migrationState`, (current) => {
    if (current?.migrationId !== state.migrationId || current?.sourceHash !== state.sourceHash ||
      current?.status !== "in-progress") return current;
    return null;
  });
  return { status: "pre-cutover-lock-released", churchId };
};
