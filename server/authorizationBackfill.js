import { FieldPath } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import {
  buildApplicationCredentialAuthorizationRecord,
  buildAuthorizationOutboxEvent,
  buildDeviceAuthorizationRecord,
  buildMembershipAuthorizationRecord,
  compareAuthorizationRecordRevision,
} from "./authorizationRevisions.js";
import { getHumanCredentialLifetime } from "./humanCredentialPolicy.js";

const COLLECTIONS = Object.freeze([
  { name: "memberships", kind: "membership" },
  { name: "workstationDevices", kind: "device", principal: "workstation" },
  { name: "displayDevices", kind: "device", principal: "display" },
  { name: "humanApiCredentials", kind: "applicationCredential" },
]);

const INACTIVE_STATUSES = new Set(["inactive", "removed", "revoked", "expired", "disabled"]);
const SAFE_STATUSES = new Set(["active", ...INACTIVE_STATUSES]);

const safeErrorCode = (error) =>
  String(error?.code || error?.name || "backfill_error")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 64);

const identityFor = (entry, document) => {
  const data = document.data();
  const churchId = String(data.churchId || "");
  const subjectId = entry.kind === "membership"
    ? String(data.membershipId || document.id)
    : entry.kind === "applicationCredential"
      ? String(data.applicationCredentialId || `hacauth_${createHash("sha256").update(document.id).digest("hex").slice(0, 32)}`)
      : document.id;
  const status = entry.kind === "applicationCredential"
    ? (data.pendingHandover === true
        ? "inactive"
        : data.status !== undefined
          ? String(data.status)
          : data.revokedAt
            ? "revoked"
            : "active")
    : String(data.status || "");
  if (churchId !== entry.churchId || !subjectId || !SAFE_STATUSES.has(status)) {
    return { invalid: true, reason: "invalid_identity_or_status" };
  }
  if (entry.kind === "membership") {
    if (typeof data.userId !== "string" || !data.userId.trim()) {
      return { invalid: true, reason: "missing_membership_user" };
    }
    if (data.membershipId && data.membershipId !== document.id) {
      return { invalid: true, reason: "membership_document_id_mismatch" };
    }
    if (status === "active" && data.revokedAt) {
      return { invalid: true, reason: "active_membership_has_revocation" };
    }
  } else if (entry.kind === "applicationCredential") {
    if (typeof data.userId !== "string" || !data.userId.trim() || !data.createdAt || !data.churchId) {
      return { invalid: true, reason: "missing_application_credential_identity_or_lifetime" };
    }
    if (status === "active" && data.revokedAt) {
      return { invalid: true, reason: "active_application_credential_has_revocation" };
    }
  } else if (status === "active" && data.revokedAt) {
    return { invalid: true, reason: "active_device_has_revocation" };
  }
  return { data, subjectId, status };
};

const buildRecord = (entry, document, currentTime) => {
  const identity = identityFor(entry, document);
  if (identity.invalid) return identity;
  const { data, subjectId, status } = identity;
  const updatedAt = new Date(currentTime).toISOString();
  if (entry.kind === "membership") {
    const hasRevision = Number.isSafeInteger(data.permissionsRevision) && data.permissionsRevision > 0;
    if (data.permissionsRevision != null && !hasRevision) {
      return { invalid: true, reason: "invalid_membership_revision" };
    }
    const membership = {
      ...data,
      membershipId: subjectId,
      churchId: entry.churchId,
      status,
      permissionsRevision: hasRevision ? data.permissionsRevision : 1,
    };
    return {
      subjectId,
      hasRevision,
      source: membership,
      record: buildMembershipAuthorizationRecord({
        membership,
        membershipId: subjectId,
        churchId: entry.churchId,
        updatedAt,
      }),
    };
  }

  if (entry.kind === "applicationCredential") {
    const hasRevision = Number.isSafeInteger(data.authorizationRevision) && data.authorizationRevision > 0;
    if (data.authorizationRevision != null && !hasRevision) {
      return { invalid: true, reason: "invalid_application_credential_revision" };
    }
    const authorizationId = subjectId;
    const lifetime = getHumanCredentialLifetime(data, {
      now: currentTime,
      idleTtlMs: Number(process.env.AUTH_SESSION_IDLE_TTL_MS || 7 * 24 * 60 * 60 * 1000),
      absoluteTtlMs: Number(process.env.AUTH_SESSION_ABSOLUTE_TTL_MS || 30 * 24 * 60 * 60 * 1000),
    });
    if (!Number.isSafeInteger(lifetime.idleExpiresAtMs)) {
      return { invalid: true, reason: "invalid_application_credential_expiry" };
    }
    const credential = {
      ...data,
      status: status === "active" && lifetime.valid ? "active" : "inactive",
      applicationCredentialId: authorizationId,
      authorizationRevision: hasRevision ? data.authorizationRevision : 1,
    };
    return {
      subjectId: authorizationId,
      hasRevision,
      hasAuthorizationId: Boolean(data.applicationCredentialId),
      needsInitialization: !hasRevision || !data.applicationCredentialId,
      source: credential,
      record: buildApplicationCredentialAuthorizationRecord({
        authorizationId,
        credential,
        revision: credential.authorizationRevision,
        expiresAt: lifetime.idleExpiresAtMs,
        updatedAt,
      }),
    };
  }

  const revisionValue = data.deviceRevision ?? data.revision;
  const hasRevision = Number.isSafeInteger(revisionValue) && revisionValue > 0;
  if (revisionValue != null && !hasRevision) {
    return { invalid: true, reason: "invalid_device_revision" };
  }
  const expectedUid = `${entry.principal}_${subjectId}`;
  if (data.authUid && data.authUid !== expectedUid) {
    return { invalid: true, reason: "device_uid_mismatch" };
  }
  const device = {
    ...data,
    churchId: entry.churchId,
    status,
    authUid: expectedUid,
    deviceRevision: hasRevision ? revisionValue : 1,
  };
  return {
    subjectId,
    hasRevision,
    hasAuthorizationId: true,
    needsInitialization: !hasRevision || !data.authUid,
    source: device,
    record: buildDeviceAuthorizationRecord({
      deviceId: subjectId,
      device,
      revision: device.deviceRevision,
      updatedAt,
    }),
  };
};

const revisionOf = (record, kind) => kind === "membership"
  ? record?.permissionsRevision
  : kind === "applicationCredential"
    ? record?.authorizationRevision
    : record?.revision;

const readRealtimeRecord = async (rtdb, path) => {
  if (!rtdb) throw new Error("realtime_database_unavailable");
  const reference = rtdb.ref(path);
  const snapshot = typeof reference.get === "function"
    ? await reference.get()
    : await reference.once("value");
  return snapshot?.val?.() ?? null;
};

export const createAuthorizationBackfill = ({
  firestore,
  realtimeDatabase,
  pageSize = 100,
  now = () => Date.now(),
  logger = () => {},
} = {}) => {
  if (!firestore) throw new TypeError("Firestore is required for authorization backfill.");
  const boundedPageSize = Math.max(1, Math.min(500, Math.floor(Number(pageSize) || 100)));

  const run = async ({
    churchId,
    dryRun = true,
    after = {},
    maxDocuments = 5_000,
    onProgress = () => {},
  } = {}) => {
    const scopedChurchId = String(churchId || "").trim();
    if (!scopedChurchId) throw new TypeError("An explicit church ID is required.");
    if (!Number.isSafeInteger(maxDocuments) || maxDocuments < 1) {
      throw new TypeError("maxDocuments must be a positive safe integer.");
    }
    const report = {
      churchId: scopedChurchId,
      dryRun: Boolean(dryRun),
      inspected: 0,
      missingRevisionFields: 0,
      missingRtdbRecords: 0,
      requiringInitialization: 0,
      requiringReconciliation: 0,
      inactiveOrRevoked: 0,
      invalidOrAmbiguous: 0,
      estimatedOperations: { firestoreReads: 0, firestoreWrites: 0, realtimeReads: 0 },
      errors: [],
      manualReview: [],
      lastDocumentIdByCollection: { ...after },
      complete: true,
    };

    const inspect = async (entry, document) => {
      report.inspected += 1;
      report.estimatedOperations.firestoreReads += 1;
      const prospective = buildRecord(entry, { id: document.id, data: () => document.data() }, now());
      if (prospective.invalid) {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: prospective.reason });
        return;
      }
      if (!prospective.hasRevision) report.missingRevisionFields += 1;
      if (prospective.record.active === false) report.inactiveOrRevoked += 1;
      report.estimatedOperations.realtimeReads += 1;
      let current;
      try {
        current = await readRealtimeRecord(realtimeDatabase, buildPath(entry.kind, scopedChurchId, prospective.subjectId));
      } catch (error) {
        report.errors.push({ collection: entry.name, recordId: document.id, code: safeErrorCode(error) });
        report.complete = false;
        return;
      }
      const comparison = compareAuthorizationRecordRevision({
        current,
        incoming: prospective.record,
        kind: entry.kind,
      });
      const currentRevision = revisionOf(current, entry.kind);
      const nextRevision = revisionOf(prospective.record, entry.kind);
      let needsPropagation = current == null || comparison.action === "apply";
      if (current == null) report.missingRtdbRecords += 1;
      if (current != null && comparison.action === "conflict") {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: comparison.reason });
        return;
      }
      if (currentRevision > nextRevision) {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: "rtdb_revision_newer_than_firestore" });
        return;
      }
      if (current != null && currentRevision < nextRevision) {
        report.requiringReconciliation += 1;
        needsPropagation = true;
      }
      if (prospective.needsInitialization) report.requiringInitialization += 1;
      if (!needsPropagation && !prospective.needsInitialization) return;

      const outboxEvent = buildAuthorizationOutboxEvent({
        kind: entry.kind,
        churchId: scopedChurchId,
        subjectId: prospective.subjectId,
        revision: nextRevision,
        record: prospective.record,
        createdAt: new Date(now()).toISOString(),
      });
      report.estimatedOperations.firestoreWrites += 1;
      if (dryRun) return;

      const ref = firestore.collection(entry.name).doc(document.id);
      const outboxRef = firestore.collection("authorizationOutbox").doc(outboxEvent.eventId);
      const result = await firestore.runTransaction(async (transaction) => {
        const freshSnapshot = await transaction.get(ref);
        const existingEventSnapshot = await transaction.get(outboxRef);
        if (!freshSnapshot.exists) return { status: "missing" };
        const fresh = { id: freshSnapshot.id, ...freshSnapshot.data() };
        const currentRevision = entry.kind === "membership"
          ? fresh.permissionsRevision
          : entry.kind === "applicationCredential"
            ? fresh.authorizationRevision
            : (fresh.deviceRevision ?? fresh.revision);
        if (fresh.churchId !== scopedChurchId) return { status: "scope_changed" };
        if (Number.isSafeInteger(currentRevision) && currentRevision > nextRevision) {
          return { status: "newer_revision" };
        }
        const freshDocument = { id: freshSnapshot.id, data: () => fresh };
        const currentBuild = buildRecord(entry, freshDocument, now());
        if (currentBuild.invalid) return { status: "invalid", reason: currentBuild.reason };
        const freshRevision = revisionOf(currentBuild.record, entry.kind);
        if (freshRevision !== nextRevision) return { status: "newer_revision" };
        const existingEvent = existingEventSnapshot.exists ? existingEventSnapshot.data() : null;
        if (existingEvent?.status === "blocked") return { status: "blocked" };
        if (existingEvent) {
          if (revisionOf(existingEvent.record, entry.kind) !== nextRevision) {
            return { status: "event_conflict", reason: "outbox_revision_mismatch" };
          }
          const eventComparison = compareAuthorizationRecordRevision({
            current: existingEvent.record,
            incoming: outboxEvent.record,
            kind: entry.kind,
          });
          if (eventComparison.action === "conflict") {
            return { status: "event_conflict", reason: eventComparison.reason };
          }
        }
        if (currentBuild.needsInitialization) {
          const initialization = entry.kind === "membership"
            ? { permissionsRevision: 1, authorizationUpdatedAt: new Date(now()).toISOString() }
            : entry.kind === "applicationCredential"
              ? {
                  authorizationRevision: currentBuild.record.authorizationRevision,
                  applicationCredentialId: currentBuild.subjectId,
                  authorizationUpdatedAt: new Date(now()).toISOString(),
                }
              : {
                  deviceRevision: 1,
                  authorizationUpdatedAt: new Date(now()).toISOString(),
                  authUid: currentBuild.source.authUid,
                };
          transaction.update(ref, initialization);
        }
        if (["pending", "processing"].includes(existingEvent?.status)) {
          return { status: "queued" };
        }
        if (!existingEvent || (existingEvent.status === "delivered" && needsPropagation)) {
          transaction.set(outboxRef, outboxEvent);
        }
        return { status: "queued" };
      });
      if (result.status === "queued") return;
      if (result.status === "newer_revision") {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: "firestore_revision_changed_during_backfill" });
      } else if (result.status === "invalid") {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: result.reason });
      } else if (result.status === "blocked") {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: "authorization_outbox_event_blocked" });
      } else if (result.status === "event_conflict") {
        report.invalidOrAmbiguous += 1;
        report.manualReview.push({ collection: entry.name, recordId: document.id, reason: result.reason });
      } else {
        report.errors.push({ collection: entry.name, recordId: document.id, code: result.status });
        report.complete = false;
      }
    };

    for (const entry of COLLECTIONS) {
      let cursor = report.lastDocumentIdByCollection[entry.name] || null;
      while (report.inspected < maxDocuments) {
        let query = firestore.collection(entry.name)
          .where("churchId", "==", scopedChurchId)
          .orderBy(FieldPath.documentId(), "asc");
        if (cursor) query = query.startAfter(cursor);
        const snapshot = await query.limit(Math.min(boundedPageSize, maxDocuments - report.inspected)).get();
        if (snapshot.empty) break;
        for (const document of snapshot.docs) {
          await inspect(entry, document);
          cursor = document.id;
          report.lastDocumentIdByCollection[entry.name] = cursor;
          onProgress({
            collection: entry.name,
            inspected: report.inspected,
            lastDocumentId: cursor,
            complete: false,
          });
        }
        if (snapshot.size < boundedPageSize) break;
      }
      if (report.inspected >= maxDocuments) {
        report.complete = false;
        break;
      }
    }
    logger({
      event: "authorization.backfill.completed",
      churchId: scopedChurchId,
      dryRun: report.dryRun,
      inspected: report.inspected,
      missingRevisionFields: report.missingRevisionFields,
      missingRtdbRecords: report.missingRtdbRecords,
      requiringInitialization: report.requiringInitialization,
      requiringReconciliation: report.requiringReconciliation,
      inactiveOrRevoked: report.inactiveOrRevoked,
      invalidOrAmbiguous: report.invalidOrAmbiguous,
      errors: report.errors.length,
      complete: report.complete,
    });
    return report;
  };

  return Object.freeze({ run });
};

const buildPath = (kind, churchId, subjectId) =>
  `churches/${churchId}/authorization/${kind === "membership"
    ? "members"
    : kind === "applicationCredential"
      ? "applicationCredentials"
      : "devices"}/${subjectId}`;
