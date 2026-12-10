import "dotenv/config";
import { serializeAuthError } from "./server/authErrorResponse.js";
import {
  classifyAuthorizationError,
  markAuthorizationEstablished,
} from "./server/authorizationResult.js";
import { buildSharedDataWriteClaims } from "./server/sharedDataAuthClaims.js";
import crypto from "node:crypto";
import { changesVolunteerContactOwnership, volunteerContactIndexFields } from "./server/volunteerContactIndex.js";
import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";
import { Resend } from "resend";
import {
  renderAccountRestoredEmail,
  renderAdminRecoveryRequestEmail,
  renderInviteAcceptedAdminEmail,
  renderInviteEmail,
  renderIntakeSubmissionsDigestEmail,
  renderScheduleAssignmentEmail,
  renderScheduleResponsesDigestEmail,
  renderServicePlanShareEmail,
  renderPairingSetupCodeEmail,
  renderPasswordResetEmail,
  renderSignInCodeEmail,
} from "./email-templates/renderEmail.tsx";
import {
  sanitizeDisplayDeviceForClient,
  sanitizeInviteForClient,
  sanitizePairingForClient,
  sanitizeWorkstationDeviceForClient,
} from "./server/authResponseSanitize.js";
import {
  buildSupportContactEmail,
  isSupportHoneypotFilled,
  parseSupportContactBody,
  resolveSupportInboxEmail,
} from "./server/supportContact.js";
import {
  createSmsConsentChallenge,
  normalizeUsPhoneNumber,
  matchesSmsConsentCancellationCapability,
  parseSmsConsentCancellationBody,
  parseSmsConsentBody,
  parseSmsConsentVerificationBody,
  sendSmsConsentVerificationCode,
  SMS_CONSENT_MAX_ATTEMPTS,
  SMS_CONSENT_TEXT,
  SMS_CONSENT_VERSION,
  smsConsentIdForChurchPhone,
  smsConsentIdForLegacyPhone,
  withSmsConsentMutationLock,
  verifySmsConsentCode,
} from "./server/smsConsent.js";
import {
  ensureWorshipSyncContentDatabase,
  provisionInitialOutlineDocuments,
} from "./server/couchContentDatabase.js";
import { getFirebaseAdminRuntime } from "./server/firebaseAdminRuntime.js";
import {
  getHumanCredentialCookieMaxAge,
  getHumanCredentialLifetime,
  nextHumanCredentialActivity,
  HUMAN_CREDENTIAL_ACTIVITY_RENEWAL_INTERVAL_MS,
} from "./server/humanCredentialPolicy.js";
import { getInviteMembershipConflict } from "./server/inviteMembershipGuards.js";
import {
  buildInviteAcceptedAccessLines,
  listEditableTeamScopeIds,
} from "./server/inviteAcceptedAccessSummary.js";
import { selectInviteAcceptedAdminRecipients } from "./server/inviteAcceptedNotifyRecipients.js";
import {
  createVolunteerIdentityOperations,
  withVolunteerIdentityMutationLocks,
  volunteerAccountLockKeys,
} from "./server/volunteerIdentity.js";
import {
  collectDigestSubmitterNames,
  decideDigestAction,
  isTeamLeadForForm,
  selectIntakeNotifyRecipients,
} from "./server/intakeNotifyRecipients.js";
import { deliveryKey as notificationDeliveryKey } from "./server/notificationLedger.js";
import {
  NOTIFICATION_CATEGORY_KEYS,
  isNotificationEnabled,
  normalizeNotificationPreferences,
  visibleNotificationCategories,
} from "./server/notificationPreferences.js";
import {
  normalizePendingBlockoutConflicts,
  verifiedBlockoutConflicts,
} from "./server/blockoutConflicts.js";
import {
  buildScheduleDigestEntries,
  scheduleDigestSubject,
} from "./server/scheduleDigestEntries.js";
import { readAssignmentCellHolderId } from "./server/scheduleResponses.js";
import {
  getChurchBrandingPath,
  normalizeChurchBrandingForStorage,
  pickPublicBoardHeaderLogoUrl,
  pickPublicPrimaryBrandColor,
  pickPublicSecondaryBrandColor,
} from "./server/churchBranding.js";
import {
  getChurchIntegrationsPath,
  normalizeChurchIntegrationsAdminUpdate,
  normalizeChurchIntegrationsForStorage,
} from "./server/churchIntegrations.js";
import {
  getCurrentServiceWorkspacePath,
  normalizeCurrentServiceWorkspaceForStorage,
  normalizeCurrentServiceWorkspacePatch,
} from "./server/currentServiceWorkspace.js";
import { createTeamsAuthHandlers } from "./server/teamsAuthHandlers.js";
import { createTeamLeadershipManager } from "./server/teamLeadership.js";
import { createTeamLeadershipRosterService } from "./server/teamLeadershipRoster.js";
import { effectiveBoardAccess } from "./server/boardAccessPolicy.js";
import { AUTHORIZATION_SHADOW_FACTS } from "./server/authorizationShadowFacts.js";
import {
  AUTHORIZATION_POLICY_VERSION,
  validateAuthorizationGrant,
} from "./shared/authorization/evaluator.js";
import {
  createLegacyAuthoritativeMembershipState,
  projectMembershipForLegacyEndpoints,
  resolveMembershipAuthorizationState,
} from "./shared/authorization/membershipState.js";
import {
  buildAuthorizationOutboxEvent,
  buildApplicationCredentialAuthorizationRecord,
  buildTrustedDeviceAuthorizationRecord,
  buildDeviceAuthorizationRecord,
  buildMembershipAuthorizationRecord,
  compareAuthorizationRecordRevision,
  applicationCredentialAuthorizationRevision,
  nextApplicationCredentialLifetimeRevision,
  nextDeviceAuthorizationRevision,
  nextApplicationCredentialAuthorizationRevision,
  membershipPermissionRevision,
  nextMembershipPermissionRevision,
} from "./server/authorizationRevisions.js";
import { createAuthorizationOutboxWorker } from "./server/authorizationOutboxWorker.js";
import { createRealtimeStaleDataCleanup } from "./server/realtimeStaleDataCleanup.js";
import { createRestrictiveAuthorizationFenceCoordinator } from "./server/restrictiveAuthorizationFence.js";
import { deriveRealtimeInstanceId } from "./server/authorizationInstance.js";
import { isHardenedRealtimeAuthorizationEnabled } from "./server/realtimeAuthorizationMode.js";
import { authorizationShadowRuntime } from "./server/authorizationShadow.js";
import { createSmsStatusWebhookHandler } from "./server/smsStatusWebhook.js";
import { createNotificationIntentHandlers } from "./server/notificationIntents.js";
import {
  createSmsInboundWebhookHandler,
  resolveTwilioInboundCallbackUrl,
} from "./server/smsInboundWebhook.js";
import {
  getSmsProviderForConfig,
  normalizeTwilioStatus,
  resolveTwilioStatusCallbackUrl,
  twilioStatusCallbackUrlForRequest,
  validateTwilioWebhookSignature,
} from "./server/smsProvider.js";

let churchContentDatabaseProvisionersForServerTests = null;
const ensureChurchContentDatabase = (...args) =>
  (churchContentDatabaseProvisionersForServerTests?.ensureDatabase ||
    ensureWorshipSyncContentDatabase)(...args);
const provisionChurchInitialOutline = (...args) =>
  (churchContentDatabaseProvisionersForServerTests?.provisionInitialOutline ||
    provisionInitialOutlineDocuments)(...args);

const SESSION_KIND_HUMAN = "human";
const SESSION_KIND_WORKSTATION = "workstation";
const SESSION_KIND_DISPLAY = "display";
const CHURCH_STATUS_ACTIVE = "active";
const CHURCH_STATUS_NEEDS_ADMIN = "needs-admin";

const APP_BASE_URL =
  process.env.AUTH_APP_BASE_URL?.replace(/\/$/, "") ||
  "https://www.worshipsync.net";
const EMAIL_CODE_TTL_MS = Number(
  process.env.AUTH_EMAIL_CODE_TTL_MS || 10 * 60 * 1000,
);
const formatEmailCodeExpiry = (ttlMs) => {
  const totalSeconds = Math.max(0, Math.ceil(ttlMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const minuteText = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const secondText = `${seconds} second${seconds === 1 ? "" : "s"}`;
  if (minutes && seconds) return `${minuteText} and ${secondText}`;
  if (minutes) return minuteText;
  return secondText;
};
const EMAIL_CODE_MAX_ATTEMPTS = Number(
  process.env.AUTH_EMAIL_CODE_MAX_ATTEMPTS || 5,
);
const PAIRING_TTL_MS = Number(
  process.env.AUTH_PAIRING_TTL_MS || 30 * 60 * 1000,
);
const PAIRING_EXPIRES_MINUTES = Math.max(1, Math.round(PAIRING_TTL_MS / 60000));
const INVITE_TTL_MS = Number(
  process.env.AUTH_INVITE_TTL_MS || 7 * 24 * 60 * 60 * 1000,
);
const DESKTOP_AUTH_TTL_MS = Number(
  process.env.AUTH_DESKTOP_AUTH_TTL_MS || 30 * 60 * 1000,
);
const DESKTOP_AUTH_EXCHANGE_TTL_MS = Number(
  process.env.AUTH_DESKTOP_AUTH_EXCHANGE_TTL_MS || 5 * 60 * 1000,
);
const DESKTOP_AUTH_POLL_INTERVAL_MS = Number(
  process.env.AUTH_DESKTOP_AUTH_POLL_INTERVAL_MS || 1500,
);
const DEVICE_PAIRING_POLL_INTERVAL_MS = DESKTOP_AUTH_POLL_INTERVAL_MS;
const DEVICE_PAIRING_STATUS_PENDING = "pending";
const DEVICE_PAIRING_STATUS_AWAITING_EXCHANGE = "awaiting_exchange";
const DEVICE_PAIRING_STATUS_EXPIRED = "expired";
const DEVICE_PAIRING_STATUS_FAILED = "failed";
/** Firestore TTL field `ttlExpireAt` (Timestamp): purge completed/failed/expired broker rows after this delay. */
const DESKTOP_AUTH_DOC_PURGE_AFTER_MS = Number(
  process.env.AUTH_DESKTOP_AUTH_DOC_PURGE_AFTER_MS || 7 * 24 * 60 * 60 * 1000,
);
/** Non-terminal broker docs: ttlExpireAt = request expiresAt + this buffer (abandoned handshakes). */
const DESKTOP_AUTH_IN_FLIGHT_TTL_BUFFER_MS = Number(
  process.env.AUTH_DESKTOP_AUTH_IN_FLIGHT_TTL_BUFFER_MS ||
    30 * 24 * 60 * 60 * 1000,
);
const RECOVERY_TTL_MS = Number(
  process.env.AUTH_RECOVERY_TTL_MS || 24 * 60 * 60 * 1000,
);
const SESSION_IDLE_TTL_MS = Number(
  process.env.AUTH_SESSION_IDLE_TTL_MS || 7 * 24 * 60 * 60 * 1000,
);
const SESSION_ABSOLUTE_TTL_MS = Number(
  process.env.AUTH_SESSION_ABSOLUTE_TTL_MS || 30 * 24 * 60 * 60 * 1000,
);

export const COLLECTIONS = {
  churches: "churches",
  users: "users",
  memberships: "memberships",
  invites: "invites",
  desktopAuthRequests: "desktopAuthRequests",
  devicePairingRequests: "devicePairingRequests",
  trustedHumanDevices: "trustedHumanDevices",
  workstationPairings: "workstationPairings",
  workstationDevices: "workstationDevices",
  displayPairings: "displayPairings",
  displayDevices: "displayDevices",
  teamRosterMembers: "teamRosterMembers",
  teamVolunteerIdentityClaims: "teamVolunteerIdentityClaims",
  teamPositions: "teamPositions",
  teamCategories: "teamCategories",
  teams: "teams",
  teamRoles: "teamRoles",
  teamQualificationAreas: "teamQualificationAreas",
  teamQualificationLevels: "teamQualificationLevels",
  teamSchedules: "teamSchedules",
  teamScheduleAssignmentBatchReceipts: "teamScheduleAssignmentBatchReceipts",
  teamSchedulePublicationEvents: "teamSchedulePublicationEvents",
  teamScheduleOccurrenceOwners: "teamScheduleOccurrenceOwners",
  portableImportCreates: "portableImportCreates",
  teamIntakeForms: "teamIntakeForms",
  teamIntakeSubmissions: "teamIntakeSubmissions",
  teamIntakeRecipients: "teamIntakeRecipients",
  servicePlans: "servicePlans",
  servicePlanTemplates: "servicePlanTemplates",
  servicePlanAssignmentHistory: "servicePlanAssignmentHistory",
  churchResources: "churchResources",
  adminRecoveryRequests: "adminRecoveryRequests",
  securityEvents: "securityEvents",
  authorizationOutbox: "authorizationOutbox",
  authorizationFenceOperations: "authorizationFenceOperations",
  // Idempotency ledger for notification sends; see server/notificationLedger.js.
  notificationDeliveries: "notificationDeliveries",
  notificationIntents: "notificationIntents",
  notificationBatches: "notificationBatches",
  smsInboundCommands: "smsInboundCommands",
  smsConsents: "smsConsents",
  churchMessagingConfigs: "churchMessagingConfigs",
  smsDeliveryAttempts: "smsDeliveryAttempts",
  churchCreationAttempts: "churchCreationAttempts",
  emailCodeChallenges: "emailCodeChallenges",
  humanApiCredentials: "humanApiCredentials",
  boardPostOwnerCredentials: "boardPostOwnerCredentials",
};

const normalizeEmail = (email = "") => email.trim().toLowerCase();
export const nowIso = () => new Date().toISOString();
const createId = (prefix) => `${prefix}_${crypto.randomUUID()}`;
const CHURCH_PROVISIONING_ATTEMPT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const churchIdForProvisioningAttempt = (uid, email, attemptId) => {
  const hasAttemptId = attemptId !== undefined && attemptId !== null && attemptId !== "";
  if (hasAttemptId &&
      (typeof attemptId !== "string" || !CHURCH_PROVISIONING_ATTEMPT_ID_PATTERN.test(attemptId))) {
    throw httpError(400, "Church provisioning attempt id is invalid.");
  }
  // Older clients omit an attempt ID. A verified UID plus email keeps their
  // retry identity stable without allowing a recreated account to adopt it.
  const attemptKey = hasAttemptId ? attemptId.toLowerCase() : `legacy:${uid}`;
  return `church_${hashValue(`${uid}\u0000${normalizeEmail(email)}\u0000${attemptKey}`).slice(0, 36)}`;
};
const createNumericCode = () => crypto.randomInt(100000, 1000000).toString();
const hashValue = (value) =>
  crypto.createHash("sha256").update(String(value)).digest("hex");
const randomSecret = (bytes = 32) => crypto.randomBytes(bytes).toString("hex");
const isInviteExpired = (invite, now = Date.now()) =>
  Boolean(invite?.expiresAt) && new Date(invite.expiresAt).getTime() <= now;
const sanitizeInviteWithBoardAccess = (invite) => {
  const controllerAccess = normalizeControllerAccess(
    invite.controllerAccess ?? invite.appAccess,
    "view",
  );
  const permissions = normalizeMembershipPermissions(
    invite.permissions,
    invite.role || "member",
  );
  return sanitizeInviteForClient({
    ...invite,
    controllerAccess,
    appAccess: legacyAppAccessForController(
      controllerAccess,
    ),
    permissions,
    boardAccess: effectiveBoardAccess({
      sessionKind: SESSION_KIND_HUMAN,
      role: invite.role,
      controllerAccess,
      permissions,
    }),
  });
};
const sanitizeInviteWithEffectiveStatus = (invite, now = Date.now()) =>
  sanitizeInviteForClient({
    ...sanitizeInviteWithBoardAccess(invite),
    ...(invite.status === "pending" && isInviteExpired(invite, now)
      ? { status: "expired" }
      : {}),
  });
// The persisted "member" value remains accepted as legacy appAccess data.
const APP_ACCESS_VALUES = new Set(["full", "music", "view", "member"]);
const TEAM_PERMISSION_VALUES = new Set(["none", "view", "edit"]);
const SERVICES_PERMISSION_VALUES = new Set(["none", "view", "edit"]);
const DESKTOP_AUTH_PROVIDER_VALUES = new Set(["google", "microsoft"]);
const DESKTOP_AUTH_STATUS_PENDING = "pending";
const DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE = "awaiting_exchange";
const DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE = "requires_email_code";
const DESKTOP_AUTH_STATUS_COMPLETED = "completed";
const DESKTOP_AUTH_STATUS_EXPIRED = "expired";
const DESKTOP_AUTH_STATUS_FAILED = "failed";
const normalizeAppAccess = (value, fallback = "view") => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  return APP_ACCESS_VALUES.has(normalized) ? normalized : fallback;
};
// Legacy appAccess compatibility: older clients still read this field, so
// membership writes mirror controllerAccess to full/music/view/member.
const normalizeControllerAccess = (value, fallback = "view") => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (normalized === "member") return "none";
  return ["none", "full", "music", "view"].includes(normalized)
    ? normalized
    : fallback;
};
const legacyAppAccessForController = (controllerAccess) =>
  controllerAccess === "none" ? "member" : controllerAccess;
const normalizeTeamPermission = (value, fallback = "none") => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  return TEAM_PERMISSION_VALUES.has(normalized) ? normalized : fallback;
};
const normalizeServicesPermission = (value, fallback = "none") => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  return SERVICES_PERMISSION_VALUES.has(normalized) ? normalized : fallback;
};
const normalizeTeamScopePermission = (value) => {
  const normalized = normalizeTeamPermission(value, "none");
  return normalized === "none" ? "" : normalized;
};
const normalizeTeamScopes = (teamScopes) => {
  if (
    !teamScopes ||
    typeof teamScopes !== "object" ||
    Array.isArray(teamScopes)
  ) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(teamScopes)
      .map(([teamId, permission]) => [
        String(teamId || "").trim(),
        normalizeTeamScopePermission(permission),
      ])
      .filter(([teamId, permission]) => teamId && permission),
  );
};
const normalizeMembershipPermissions = (
  permissions,
  role = "member",
) => {
  if (role === "admin") {
    return {
      teams: "edit",
      services: "edit",
      teamScopes: normalizeTeamScopes(permissions?.teamScopes),
      boards: { moderate: permissions?.boards?.moderate === true },
    };
  }
  return {
    teams: normalizeTeamPermission(permissions?.teams, "none"),
    services: normalizeServicesPermission(permissions?.services, "none"),
    teamScopes: normalizeTeamScopes(permissions?.teamScopes),
    boards: { moderate: permissions?.boards?.moderate === true },
  };
};
const mergeMembershipPermissions = (current = {}, incoming = {}) => ({
  ...current,
  ...incoming,
  boards: {
    ...(current?.boards || {}),
    ...(incoming?.boards || {}),
  },
});
// A compare-and-swap token for access only. Preference/profile changes must not
// invalidate an access draft, and map insertion order must not cause conflicts.
const membershipAccessRevision = (membership) => {
  const permissions = normalizeMembershipPermissions(membership.permissions, membership.role);
  return hashValue(JSON.stringify([
    membership.churchId, membership.userId, membership.role,
    normalizeControllerAccess(membership.role === "admin" ? "full" : membership.controllerAccess ?? membership.appAccess),
    permissions.teams, permissions.services, Object.entries(permissions.teamScopes).sort(),
    permissions.boards.moderate,
  ]));
};
const membershipAccessLevel = (value) => ({
  none: 0,
  view: 1,
  music: 2,
  edit: 2,
  full: 3,
})[String(value || "").toLowerCase()] ?? 0;
const membershipAccessWasReduced = (previous, next) => {
  if (membershipAccessLevel(normalizeControllerAccess(
    previous.controllerAccess ?? previous.appAccess,
  )) > membershipAccessLevel(next.controllerAccess)) return true;
  const previousPermissions = normalizeMembershipPermissions(previous.permissions, previous.role);
  const nextPermissions = normalizeMembershipPermissions(next.permissions, previous.role);
  for (const key of ["teams", "services"]) {
    if (membershipAccessLevel(previousPermissions[key]) > membershipAccessLevel(nextPermissions[key])) return true;
  }
  const teamIds = new Set([
    ...Object.keys(previousPermissions.teamScopes),
    ...Object.keys(nextPermissions.teamScopes),
  ]);
  for (const teamId of teamIds) {
    if (membershipAccessLevel(previousPermissions.teamScopes[teamId]) >
        membershipAccessLevel(nextPermissions.teamScopes[teamId])) return true;
  }
  return previousPermissions.boards.moderate && !nextPermissions.boards.moderate;
};
const assertLegacyPermissionMutationAllowed = (membership) => {
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) throw httpError(503, "Current authorization state could not be verified.", "AUTHORIZATION_UNAVAILABLE");
  if (state.source === "grant-authoritative") {
    throw httpError(409, "This member's permissions require a grant-aware client.", "AUTHORIZATION_SOURCE_CHANGED");
  }
};
const memberAccessConflict = () => httpError(409,
  "Access changed. Close and reopen access settings to review the latest changes.",
  "MEMBER_ACCESS_CONFLICT",
);
const normalizeMembershipPermissionsForChurch = async ({
  permissions,
  role,
  churchId,
  transaction,
}) => {
  const normalized = normalizeMembershipPermissions(permissions, role);
  const scopes = Object.entries(normalized.teamScopes);
  if (scopes.length === 0) return normalized;
  const db = requireFirestore();
  const teams = db && !transaction
    ? (await db.getAll(...scopes.map(([teamId]) => db.collection(COLLECTIONS.teams).doc(teamId))))
      .map((snapshot) => snapshot.data())
    : await Promise.all(scopes.map(async ([teamId]) => transaction
      ? (await transaction.get(db.collection(COLLECTIONS.teams).doc(teamId))).data()
      : getDoc(COLLECTIONS.teams, teamId)));
  const validScopes = scopes.map(([teamId, scope], index) => {
    const team = teams[index];
    return team && team.churchId === churchId && !team.archivedAt
      ? [teamId, scope]
      : null;
  });
  return {
    ...normalized,
    teamScopes: Object.fromEntries(validScopes.filter(Boolean)),
  };
};
// Per-user notification preferences stored on the membership, one tri-state per
// category ("default" resolves per category at send time) so a default can
// change without rewriting rows. Catalog: server/notificationPreferences.js.
const normalizeMembershipNotifications = (notifications) =>
  normalizeNotificationPreferences(notifications);
const hasAnyTeamScope = (permissions) =>
  Object.keys(permissions?.teamScopes || {}).length > 0;
const hasTeamScope = (permissions, teamId, required = "view") => {
  const scopedPermission = permissions?.teamScopes?.[teamId];
  return (
    scopedPermission === "edit" ||
    (required === "view" && scopedPermission === "view")
  );
};
const normalizeDesktopAuthProvider = (value) => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  return DESKTOP_AUTH_PROVIDER_VALUES.has(normalized) ? normalized : "";
};

const httpError = (statusCode, message, code) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (code) error.code = code;
  return error;
};

const logAuthEvent = (level, event, details = {}) => {
  const line = JSON.stringify({
    scope: "auth",
    event,
    ...details,
    at: nowIso(),
  });
  const logger =
    level === "error"
      ? console.error
      : level === "warn"
        ? console.warn
        : console.log;
  logger(line);
};

const respondInviteAccessError = (res, error) => {
  const statusCode =
    Number.isInteger(error?.statusCode) && error.statusCode >= 400
      ? error.statusCode
      : 500;
  if (statusCode >= 500) {
    logAuthEvent("error", "invite.access.update.error", {
      message: error.message,
    });
  }
  return res.status(statusCode).json(serializeAuthError(error, {
    errorMessage:
      statusCode < 500 && error?.message
        ? error.message
        : "Could not update invite access. Try again in a moment.",
  }));
};

const validateUpdateInviteAccessPayload = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw httpError(400, "Invalid request body.");
  }
  const role =
    body.role === "admin" ? "admin" : body.role === "member" ? "member" : null;
  if (!role) {
    throw httpError(400, "Choose a valid role.");
  }
  const hasControllerAccess = Object.prototype.hasOwnProperty.call(body, "controllerAccess");
  const controllerAccess = normalizeControllerAccess(
    hasControllerAccess ? body.controllerAccess : body.appAccess,
    "",
  );
  if (!controllerAccess) {
    throw httpError(400, "Choose a valid access level.");
  }
  if (role === "admin" && controllerAccess !== "full") {
    throw httpError(400, "Admins must keep full access.");
  }
  const permissions = body.permissions;
  if (
    permissions !== undefined &&
    (typeof permissions !== "object" ||
      Array.isArray(permissions) ||
      permissions === null)
  ) {
    throw httpError(400, "Invalid permissions.");
  }
  return {
    role,
    controllerAccess,
    appAccess: legacyAppAccessForController(controllerAccess),
    permissions,
  };
};

const firebaseRuntime = getFirebaseAdminRuntime({
  onInvalidCredentials: (error) =>
    logAuthEvent("error", "firebase.admin.credentials.invalid", {
      message: error.message,
      hint: "FIREBASE_PRIVATE_KEY must be the exact private_key string from the Firebase service account JSON. In .env use one line with \\n between PEM lines, or real newlines inside double quotes.",
    }),
});

let firestoreTestOverride = null;
let realtimeDatabaseTestOverride = null;

/** In production, auth persistence must use Firestore — in-memory Maps are not safe for deploys. */
if (process.env.NODE_ENV === "production" && !firebaseRuntime?.db) {
  throw new Error(
    "Firestore is required in production. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY to the Firebase service account used by this server.",
  );
}

/** Display name for Resend "from" when RESEND_FROM_EMAIL is a bare address. Set to "" to omit. */
const formatResendDisplayName = (name) => {
  const s = String(name).trim();
  if (!s) return "";
  if (/[",<>]/.test(s)) {
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return s;
};

const buildResendFrom = (
  addressEnvName = "RESEND_FROM_EMAIL",
  nameEnvName = "RESEND_FROM_NAME",
) => {
  const addr = process.env[addressEnvName]?.trim();
  if (!addr) return null;
  if (addr.includes("<") && addr.includes(">")) {
    return addr;
  }
  const nameRaw = process.env[nameEnvName];
  const display = formatResendDisplayName(
    nameRaw === undefined ? "WorshipSync" : nameRaw,
  );
  if (!display) {
    return addr;
  }
  return `${display} <${addr}>`;
};

const resendFromEmail = buildResendFrom();
const resendServicePlanFromEmail = buildResendFrom(
  "RESEND_SERVICE_PLAN_FROM_EMAIL",
  "RESEND_SERVICE_PLAN_FROM_NAME",
);
const resendNotificationFromEmail =
  buildResendFrom(
    "RESEND_NOTIFICATION_FROM_EMAIL",
    "RESEND_NOTIFICATION_FROM_NAME",
  ) || resendServicePlanFromEmail;
const resendWebhookSecret = process.env.RESEND_WEBHOOK_SECRET || null;
const resendClient =
  process.env.RESEND_API_KEY && resendFromEmail
    ? new Resend(process.env.RESEND_API_KEY)
    : null;

const sessionCookieName = "worshipsync_sid";
const humanApiCredentialCookieName = "worshipsync_human_auth";
const sessionSecret = process.env.AUTH_SESSION_SECRET;
const inviteTokenEncryptionKey = crypto
  .createHash("sha256")
  .update(
    process.env.AUTH_INVITE_TOKEN_ENCRYPTION_KEY ||
      sessionSecret ||
      "dev-auth-secret",
  )
  .digest();

if (process.env.NODE_ENV === "production" && !sessionSecret) {
  throw new Error("AUTH_SESSION_SECRET must be set in production.");
}

export const authSessionConfig = {
  name: sessionCookieName,
  secret: sessionSecret || "dev-auth-secret",
  resave: false,
  saveUninitialized: false,
  rolling: true,
  unset: "destroy",
  proxy: process.env.NODE_ENV === "production",
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV !== "development",
    maxAge: SESSION_IDLE_TTL_MS,
    domain: process.env.AUTH_COOKIE_DOMAIN || undefined,
    path: process.env.AUTH_COOKIE_PATH || "/",
  },
};

export const authRuntimeInfo = {
  hasFirebaseAdmin: Boolean(firebaseRuntime?.auth),
  hasFirestore: Boolean(firebaseRuntime?.db),
  hasRealtimeDatabase: Boolean(firebaseRuntime?.rtdb),
  hasResend: Boolean(resendClient),
};

/** Logo URL for public board attendee / presentation views (RTDB branding by church id). */
export const readChurchPublicBoardHeaderLogoUrl = async (churchId) => {
  const chrome = await readChurchPublicBrandingChrome(churchId);
  return chrome.logoUrl;
};

/** Public-safe branding chrome: header logo URL and optional brand colors. */
export const readChurchPublicBrandingChrome = async (churchId) => {
  const trimmed = String(churchId || "").trim();
  if (!trimmed || !firebaseRuntime?.rtdb) {
    return { logoUrl: "", primaryColor: "", secondaryColor: "" };
  }
  try {
    const snap = await firebaseRuntime.rtdb
      .ref(getChurchBrandingPath(trimmed))
      .once("value");
    const branding = snap.val();
    return {
      logoUrl: pickPublicBoardHeaderLogoUrl(branding),
      primaryColor: pickPublicPrimaryBrandColor(branding),
      secondaryColor: pickPublicSecondaryBrandColor(branding),
    };
  } catch (error) {
    logAuthEvent("warn", "church.public_branding_chrome.read_failed", {
      churchId: trimmed,
      message: error instanceof Error ? error.message : String(error),
    });
    return { logoUrl: "", primaryColor: "", secondaryColor: "" };
  }
};

const memoryState = {
  churches: new Map(),
  chatSettings: new Map(),
  users: new Map(),
  memberships: new Map(),
  invites: new Map(),
  desktopAuthRequests: new Map(),
  devicePairingRequests: new Map(),
  trustedHumanDevices: new Map(),
  workstationPairings: new Map(),
  workstationDevices: new Map(),
  displayPairings: new Map(),
  displayDevices: new Map(),
  teamRosterMembers: new Map(),
  teamVolunteerIdentityClaims: new Map(),
  teamPositions: new Map(),
  teamCategories: new Map(),
  teams: new Map(),
  teamRoles: new Map(),
  teamQualificationAreas: new Map(),
  teamQualificationLevels: new Map(),
  teamSchedules: new Map(),
  teamScheduleAssignmentBatchReceipts: new Map(),
  teamSchedulePublicationEvents: new Map(),
  teamScheduleOccurrenceOwners: new Map(),
  portableImportCreates: new Map(),
  teamIntakeForms: new Map(),
  teamIntakeSubmissions: new Map(),
  teamIntakeRecipients: new Map(),
  churchServiceTimes: new Map(),
  servicePlans: new Map(),
  servicePlanTemplates: new Map(),
  servicePlanAssignmentHistory: new Map(),
  churchResources: new Map(),
  adminRecoveryRequests: new Map(),
  securityEvents: new Map(),
  authorizationOutbox: new Map(),
  notificationDeliveries: new Map(),
  notificationIntents: new Map(),
  notificationBatches: new Map(),
  smsInboundCommands: new Map(),
  smsConsents: new Map(),
  churchMessagingConfigs: new Map(),
  smsDeliveryAttempts: new Map(),
  churchCreationAttempts: new Map(),
  emailCodeChallenges: new Map(),
  humanApiCredentials: new Map(),
  boardPostOwnerCredentials: new Map(),
};

const normalizeChurchServiceTimes = (value) => {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (!value || typeof value !== "object") return [];
  return Object.values(value).filter(Boolean);
};

/**
 * Service times live in Realtime Database rather than the Teams Firestore
 * collections. Legacy schedules need this authoritative source only when an
 * occurrence predates requirement snapshots.
 */
const readChurchServiceTimes = async (churchId) => {
  const normalizedChurchId = String(churchId || "").trim();
  if (!normalizedChurchId) return [];
  if (!firebaseRuntime?.rtdb) {
    return memoryState.churchServiceTimes.get(normalizedChurchId) || [];
  }
  try {
    const snapshot = await firebaseRuntime.rtdb
      .ref(`churches/${normalizedChurchId}/data/services`)
      .once("value");
    return normalizeChurchServiceTimes(snapshot.val());
  } catch (error) {
    logAuthEvent("warn", "church.service_times.read_failed", {
      churchId: normalizedChurchId,
      message: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
};

const readChurchServiceTimesForTransfer = async (churchId) => {
  const normalizedChurchId = String(churchId || "").trim();
  if (!normalizedChurchId) return [];
  if (!firebaseRuntime?.rtdb) {
    return memoryState.churchServiceTimes.get(normalizedChurchId) || [];
  }
  const snapshot = await firebaseRuntime.rtdb
    .ref(`churches/${normalizedChurchId}/data/services`)
    .once("value");
  return normalizeChurchServiceTimes(snapshot.val());
};

const updateChurchServiceTimes = async (churchId, update) => {
  const normalizedChurchId = String(churchId || "").trim();
  if (!normalizedChurchId || typeof update !== "function") {
    throw new Error("Church and service update are required.");
  }
  if (!firebaseRuntime?.rtdb) {
    const current = memoryState.churchServiceTimes.get(normalizedChurchId) || [];
    const next = update(JSON.parse(JSON.stringify(current)));
    memoryState.churchServiceTimes.set(normalizedChurchId, JSON.parse(JSON.stringify(next)));
    return next;
  }
  const reference = firebaseRuntime.rtdb.ref(`churches/${normalizedChurchId}/data/services`);
  const result = await reference.transaction((current) => update(normalizeChurchServiceTimes(current)));
  if (!result.committed) throw new Error("Service settings changed before the import could be saved.");
  return normalizeChurchServiceTimes(result.snapshot.val());
};

const collectionMap = {
  [COLLECTIONS.churches]: memoryState.churches,
  chatSettings: memoryState.chatSettings,
  [COLLECTIONS.users]: memoryState.users,
  [COLLECTIONS.memberships]: memoryState.memberships,
  [COLLECTIONS.invites]: memoryState.invites,
  [COLLECTIONS.desktopAuthRequests]: memoryState.desktopAuthRequests,
  [COLLECTIONS.devicePairingRequests]: memoryState.devicePairingRequests,
  [COLLECTIONS.trustedHumanDevices]: memoryState.trustedHumanDevices,
  [COLLECTIONS.workstationPairings]: memoryState.workstationPairings,
  [COLLECTIONS.workstationDevices]: memoryState.workstationDevices,
  [COLLECTIONS.displayPairings]: memoryState.displayPairings,
  [COLLECTIONS.displayDevices]: memoryState.displayDevices,
  [COLLECTIONS.teamRosterMembers]: memoryState.teamRosterMembers,
  [COLLECTIONS.teamVolunteerIdentityClaims]: memoryState.teamVolunteerIdentityClaims,
  [COLLECTIONS.teamPositions]: memoryState.teamPositions,
  [COLLECTIONS.teamCategories]: memoryState.teamCategories,
  [COLLECTIONS.teams]: memoryState.teams,
  [COLLECTIONS.teamRoles]: memoryState.teamRoles,
  [COLLECTIONS.teamQualificationAreas]: memoryState.teamQualificationAreas,
  [COLLECTIONS.teamQualificationLevels]: memoryState.teamQualificationLevels,
  [COLLECTIONS.teamSchedules]: memoryState.teamSchedules,
  [COLLECTIONS.teamScheduleAssignmentBatchReceipts]: memoryState.teamScheduleAssignmentBatchReceipts,
  [COLLECTIONS.teamSchedulePublicationEvents]: memoryState.teamSchedulePublicationEvents,
  [COLLECTIONS.teamScheduleOccurrenceOwners]: memoryState.teamScheduleOccurrenceOwners,
  [COLLECTIONS.portableImportCreates]: memoryState.portableImportCreates,
  [COLLECTIONS.teamIntakeForms]: memoryState.teamIntakeForms,
  [COLLECTIONS.teamIntakeSubmissions]: memoryState.teamIntakeSubmissions,
  [COLLECTIONS.teamIntakeRecipients]: memoryState.teamIntakeRecipients,
  [COLLECTIONS.servicePlans]: memoryState.servicePlans,
  [COLLECTIONS.servicePlanTemplates]: memoryState.servicePlanTemplates,
  [COLLECTIONS.servicePlanAssignmentHistory]:
    memoryState.servicePlanAssignmentHistory,
  [COLLECTIONS.churchResources]: memoryState.churchResources,
  [COLLECTIONS.adminRecoveryRequests]: memoryState.adminRecoveryRequests,
  [COLLECTIONS.securityEvents]: memoryState.securityEvents,
  [COLLECTIONS.authorizationOutbox]: memoryState.authorizationOutbox,
  [COLLECTIONS.notificationDeliveries]: memoryState.notificationDeliveries,
  [COLLECTIONS.notificationIntents]: memoryState.notificationIntents,
  [COLLECTIONS.notificationBatches]: memoryState.notificationBatches,
  [COLLECTIONS.smsInboundCommands]: memoryState.smsInboundCommands,
  [COLLECTIONS.smsConsents]: memoryState.smsConsents,
  [COLLECTIONS.churchMessagingConfigs]: memoryState.churchMessagingConfigs,
  [COLLECTIONS.smsDeliveryAttempts]: memoryState.smsDeliveryAttempts,
  [COLLECTIONS.churchCreationAttempts]: memoryState.churchCreationAttempts,
  [COLLECTIONS.emailCodeChallenges]: memoryState.emailCodeChallenges,
  [COLLECTIONS.humanApiCredentials]: memoryState.humanApiCredentials,
  [COLLECTIONS.boardPostOwnerCredentials]: memoryState.boardPostOwnerCredentials,
};

const rateLimits = new Map();
const inviteMutationQueues = new Map();
const churchAdminMutationQueues = new Map();
const withChurchAdminMutationLock = async (churchId, operation) => {
  const previous = churchAdminMutationQueues.get(churchId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const current = previous.then(() => gate);
  churchAdminMutationQueues.set(churchId, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (churchAdminMutationQueues.get(churchId) === current) {
      churchAdminMutationQueues.delete(churchId);
    }
  }
};
const churchCreationQueues = new Map();
const withChurchCreationQueue = async (key, work) => {
  const previous = churchCreationQueues.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  churchCreationQueues.set(key, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (churchCreationQueues.get(key) === current) churchCreationQueues.delete(key);
  }
};
const RATE_LIMIT_SWEEP_INTERVAL = 200;
let rateLimitEnforcementCount = 0;

const sweepExpiredRateLimits = (now) => {
  for (const [bucketKey, bucket] of rateLimits.entries()) {
    const blockedUntil = Number(bucket?.blockedUntil || 0);
    const resetAt = Number(bucket?.resetAt || 0);
    if (blockedUntil <= now && resetAt <= now) {
      rateLimits.delete(bucketKey);
    }
  }
};

const withInviteMutationLock = async (inviteId, operation) => {
  const previous = inviteMutationQueues.get(inviteId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const current = previous.then(() => gate);
  inviteMutationQueues.set(inviteId, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (inviteMutationQueues.get(inviteId) === current) {
      inviteMutationQueues.delete(inviteId);
    }
  }
};

/**
 * Use the direct request IP for auth rate limits.
 * We intentionally avoid trusting X-Forwarded-For here because this server does
 * not enforce a trusted proxy chain itself, so clients could spoof buckets.
 */
const getClientIp = (req) =>
  String(req.socket?.remoteAddress || req.ip || "unknown").trim();

const enforceRateLimit = ({ scope, key, limit, windowMs, blockMs }) => {
  const bucketKey = `${scope}:${key}`;
  const now = Date.now();
  rateLimitEnforcementCount += 1;
  if (
    rateLimits.size > 0 &&
    rateLimitEnforcementCount % RATE_LIMIT_SWEEP_INTERVAL === 0
  ) {
    sweepExpiredRateLimits(now);
  }

  const current = rateLimits.get(bucketKey) || {
    count: 0,
    resetAt: now + windowMs,
    blockedUntil: 0,
  };

  if (current.blockedUntil && current.blockedUntil > now) {
    throw httpError(429, "Too many attempts. Wait a moment and try again.");
  }

  if (current.resetAt <= now) {
    current.count = 0;
    current.resetAt = now + windowMs;
    current.blockedUntil = 0;
  }

  current.count += 1;
  if (current.count > limit) {
    current.blockedUntil = now + blockMs;
    rateLimits.set(bucketKey, current);
    throw httpError(429, "Too many attempts. Wait a moment and try again.");
  }

  rateLimits.set(bucketKey, current);
};

export const enforcePublicBoardRateLimit = (
  req,
  { scope, key, limit, windowMs, blockMs = windowMs },
) =>
  enforceRateLimit({
    scope,
    key: `${key}:${getClientIp(req)}`,
    limit,
    windowMs,
    blockMs,
  });

const getCookies = (req) => {
  const header = req.headers?.cookie || "";
  return header.split(";").reduce((cookies, chunk) => {
    const [rawName, ...rest] = chunk.split("=");
    const name = rawName?.trim();
    if (!name) return cookies;
    cookies[name] = decodeURIComponent(rest.join("=").trim());
    return cookies;
  }, {});
};

const parseDeviceTokens = (req) => {
  const cookies = getCookies(req);
  return {
    workstationToken:
      req.headers["x-workstation-token"] ||
      req.body?.workstationToken ||
      cookies.worshipsync_workstation ||
      null,
    displayToken:
      req.headers["x-display-token"] ||
      req.body?.displayToken ||
      cookies.worshipsync_display ||
      null,
  };
};

const parseAuthorizationBearerToken = (req) => {
  const raw = String(
    req.headers.authorization || req.headers.Authorization || "",
  ).trim();
  const match = /^Bearer\s+(\S+)/i.exec(raw);
  return match ? match[1].trim() : "";
};

const parseHumanApiCredential = (req) => {
  const electronBearerToken = req.headers?.["x-worshipsync-client"] === "electron"
    ? parseAuthorizationBearerToken(req)
    : "";
  if (electronBearerToken) {
    return { token: electronBearerToken, source: "bearer" };
  }
  const cookieToken = getCookies(req)[humanApiCredentialCookieName];
  if (typeof cookieToken === "string" && cookieToken) {
    return { token: cookieToken, source: "cookie" };
  }
  const bearerToken = parseAuthorizationBearerToken(req);
  return bearerToken ? { token: bearerToken, source: "bearer" } : null;
};

const isPackagedElectronCredentialRequest = (req) =>
  req.headers?.["x-worshipsync-client"] === "electron" &&
  (req.headers?.origin === "null" || req.headers?.origin === "file://");

/**
 * Per-screen display setting overrides, validated server-side.
 *
 * Only known keys with the right types survive, and font sizes are clamped, so
 * a crafted request cannot store values a display surface would then render.
 * Absent keys mean "inherit the display's default" and are dropped rather than
 * stored as null.
 */
const DISPLAY_SETTING_BOOLEANS = [
  "showClock",
  "showTimer",
  "showNextSlide",
  "showBackground",
  "localVideoAudioEnabled",
  "isHeadless",
];

const sanitizeDisplaySettings = (raw) => {
  if (!raw || typeof raw !== "object") return null;
  const next = {};
  for (const key of DISPLAY_SETTING_BOOLEANS) {
    if (typeof raw[key] === "boolean") next[key] = raw[key];
  }
  for (const key of ["clockFontSize", "timerFontSize"]) {
    const size = Number(raw[key]);
    if (Number.isFinite(size)) {
      next[key] = Math.min(200, Math.max(10, Math.round(size)));
    }
  }
  const localVideoVolume = Number(raw.localVideoVolume);
  if (raw.localVideoVolume != null && Number.isFinite(localVideoVolume)) {
    next.localVideoVolume = Math.min(
      100,
      Math.max(0, Math.round(localVideoVolume)),
    );
  }
  if (typeof raw.timerId === "string" && raw.timerId.trim()) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw.timerId.trim())) {
      throw httpError(400, "That timer is not valid.");
    }
    next.timerId = raw.timerId.trim();
  } else if (raw.timerId === null) {
    next.timerId = null;
  }
  return Object.keys(next).length ? next : null;
};

const humanApiCredentialDocId = (token) => `hac_${hashValue(token)}`;
// A replacement stays claimable only as long as its own idle lifetime, and
// never beyond the parent credential's original absolute expiry.
const HUMAN_CREDENTIAL_HANDOVER_TTL_MS = SESSION_IDLE_TTL_MS;

const humanApiCredentialLifetime = (credential, now = Date.now()) =>
  getHumanCredentialLifetime(credential, {
    now,
    idleTtlMs: SESSION_IDLE_TTL_MS,
    absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
  });

const humanApiCredentialWithinTtl = (credential, now = Date.now()) =>
  humanApiCredentialLifetime(credential, now).valid;

const applicationCredentialExpiresAt = (credential, now = Date.now()) => {
  const lifetime = humanApiCredentialLifetime(credential, now);
  return Number.isSafeInteger(lifetime.idleExpiresAtMs)
    ? Math.max(1, Math.floor(Math.min(lifetime.idleExpiresAtMs, lifetime.absoluteExpiresAtMs)))
    : Math.max(1, now);
};

const applicationCredentialAuthorizationOutboxEvent = (credential, updatedAt = nowIso()) => {
  const authorizationId = credential.applicationCredentialId;
  const revision = applicationCredentialAuthorizationRevision(credential);
  if (!authorizationId || !credential.churchId || !credential.userId) {
    throw new TypeError("Application credential authorization identity is incomplete.");
  }
  const record = buildApplicationCredentialAuthorizationRecord({
    authorizationId,
    credential,
    revision,
    expiresAt: applicationCredentialExpiresAt(credential),
    updatedAt,
  });
  return buildAuthorizationOutboxEvent({
    kind: "applicationCredential",
    churchId: credential.churchId,
    subjectId: authorizationId,
    revision,
    record,
    createdAt: updatedAt,
  });
};

const makeApplicationCredentialAuthorizationChange = (
  credential,
  changes,
  updatedAt = nowIso(),
) => {
  const next = {
    ...credential,
    ...changes,
    applicationCredentialId: credential.applicationCredentialId || crypto.randomUUID(),
    authorizationRevision: nextApplicationCredentialAuthorizationRevision(credential),
    authorizationUpdatedAt: updatedAt,
  };
  return {
    credential: next,
    event: applicationCredentialAuthorizationOutboxEvent(next, updatedAt),
  };
};

const makeApplicationCredentialLifetimeChange = (
  credential,
  changes,
  updatedAt = nowIso(),
) => {
  const next = {
    ...credential,
    ...changes,
    applicationCredentialId: credential.applicationCredentialId || crypto.randomUUID(),
    lifetimeRevision: nextApplicationCredentialLifetimeRevision(credential),
    authorizationUpdatedAt: updatedAt,
  };
  return {
    credential: next,
    event: applicationCredentialAuthorizationOutboxEvent(next, updatedAt),
  };
};

const revokeHumanApiCredentialByBearerHeader = async (req) => {
  const presentedCredential = parseHumanApiCredential(req);
  if (!presentedCredential) return [];
  const [storedCredential] = await queryDocs(
    COLLECTIONS.humanApiCredentials,
    [{ field: "credentialHash", value: hashValue(presentedCredential.token) }],
    { limit: 1 },
  );
  if (!storedCredential) return [];
  const db = requireFirestore();
  const currentPresentedCredential = await getDoc(COLLECTIONS.humanApiCredentials, storedCredential.id);
  if (!currentPresentedCredential || currentPresentedCredential.revokedAt) return [];
  const revokedAt = nowIso();
  if (db) {
    const fenceOperations = new Map();
    const targetRecords = new Map([[storedCredential.id, currentPresentedCredential]]);
    if (currentPresentedCredential.pendingHandover && currentPresentedCredential.parentCredentialId) {
      const parent = await getDoc(COLLECTIONS.humanApiCredentials, currentPresentedCredential.parentCredentialId);
      if (parent) targetRecords.set(currentPresentedCredential.parentCredentialId, parent);
    }
    try {
      for (const [targetId, target] of targetRecords) {
        const operation = await restrictiveAuthorizationFences.begin({
          kind: "applicationCredential",
          churchId: target.churchId,
          subjectId: target.applicationCredentialId,
          documentId: targetId,
        });
        if (!operation) throw authorizationStateUnavailable();
        fenceOperations.set(targetId, operation);
      }
    } catch (error) {
      await Promise.all([...fenceOperations.values()].filter(Boolean).map((operation) =>
        restrictiveAuthorizationFences.recoverOperation(operation, { force: true })));
      throw error;
    }
    const credentials = db.collection(COLLECTIONS.humanApiCredentials);
    const presentedRef = credentials.doc(storedCredential.id);
    let result;
    try {
      result = await db.runTransaction(async (transaction) => {
      const presentedSnapshot = await transaction.get(presentedRef);
      if (!presentedSnapshot.exists) return { eventIds: [], auditEvents: [] };
      const record = { id: presentedSnapshot.id, ...presentedSnapshot.data() };
      if (record.revokedAt) return { eventIds: [], auditEvents: [] };
      let relatedRef = null;
      let relatedSnapshot = null;
      if (record.pendingHandover && record.parentCredentialId) {
        if (!fenceOperations.has(record.parentCredentialId)) throw authorizationStateUnavailable();
        relatedRef = credentials.doc(record.parentCredentialId);
        relatedSnapshot = await transaction.get(relatedRef);
      } else if (record.pendingReplacementId) {
        relatedRef = credentials.doc(record.pendingReplacementId);
        relatedSnapshot = await transaction.get(relatedRef);
      }
      const fenceOperationRefs = new Map();
      for (const [targetId, operation] of fenceOperations) {
        if (operation) {
          fenceOperationRefs.set(targetId, await restrictiveAuthorizationFences.getForTransaction(
            transaction,
            db,
            operation,
          ));
        }
      }
      const revisedRecords = [makeApplicationCredentialAuthorizationChange(record, {
        revokedAt,
        pendingReplacementId: null,
        pendingReplacementExpiresAt: null,
      }, revokedAt)];
      const auditEvents = [createSecurityEventRecord({
        type: "human_credential_revoked",
        churchId: record.churchId,
        userId: record.userId,
        applicationCredentialId: revisedRecords[0].credential.applicationCredentialId,
        previousCredentialRevision: applicationCredentialAuthorizationRevision(record),
        credentialRevision: revisedRecords[0].credential.authorizationRevision,
      })];
      if (relatedRef && relatedSnapshot?.exists) {
        const related = relatedSnapshot.data();
        const isRelatedPendingChild = record.pendingHandover
          ? related.pendingReplacementId === record.id
          : related.pendingHandover && related.parentCredentialId === record.id;
        if (isRelatedPendingChild && !related.revokedAt) {
          const relatedRecord = { id: relatedSnapshot.id, ...related };
          const revised = makeApplicationCredentialAuthorizationChange(
            relatedRecord,
            { revokedAt },
            revokedAt,
          );
          revisedRecords.push(revised);
          auditEvents.push(createSecurityEventRecord({
            type: "human_credential_revoked",
            churchId: relatedRecord.churchId,
            userId: relatedRecord.userId,
            applicationCredentialId: revised.credential.applicationCredentialId,
            previousCredentialRevision: applicationCredentialAuthorizationRevision(relatedRecord),
            credentialRevision: revised.credential.authorizationRevision,
          }));
        }
      }
      const eventIds = [];
      for (const revised of revisedRecords) {
        const { id: documentId, ...persistedCredential } = revised.credential;
        const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
          transaction,
          fenceOperations.get(documentId),
          fenceOperationRefs.get(documentId),
          revised.event,
        );
        transaction.update(credentials.doc(documentId), persistedCredential);
        stageAuthorizationOutboxEvent(transaction, db, fencedEvent);
        eventIds.push(fencedEvent.eventId);
      }
      for (const auditEvent of auditEvents) {
        transaction.create(db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId), auditEvent);
      }
      return { eventIds, auditEvents };
      });
    } catch (error) {
      await Promise.all([...fenceOperations.values()].filter(Boolean).map((operation) =>
        restrictiveAuthorizationFences.recoverOperation(operation, { force: true })));
      throw error;
    }
    if (!result.eventIds.length) {
      await Promise.all([...fenceOperations.values()].filter(Boolean).map((operation) =>
        restrictiveAuthorizationFences.recoverOperation(operation, { force: true })));
    }
    await Promise.all(result.eventIds.map((eventId) => dispatchAuthorizationOutboxBestEffort(eventId)));
    logCommittedSecurityEvents(result.auditEvents);
    return result.eventIds;
  }

  const credentials = collectionMap[COLLECTIONS.humanApiCredentials];
  const storedRecord = credentials.get(storedCredential.id);
  const record = storedRecord
    ? { id: storedCredential.id, ...storedRecord }
    : null;
  if (!record || record.revokedAt) return [];
  const revisedRecords = [makeApplicationCredentialAuthorizationChange(record, {
    revokedAt,
    pendingReplacementId: null,
    pendingReplacementExpiresAt: null,
  }, revokedAt)];
  const relatedId = record.pendingHandover
    ? record.parentCredentialId
    : record.pendingReplacementId;
  const relatedValue = relatedId ? credentials.get(relatedId) : null;
  const related = relatedValue ? { id: relatedId, ...relatedValue } : null;
  const isRelatedPendingChild = record.pendingHandover
    ? related?.pendingReplacementId === record.id
    : related?.pendingHandover && related.parentCredentialId === record.id;
  if (related && isRelatedPendingChild && !related.revokedAt) {
    revisedRecords.push(makeApplicationCredentialAuthorizationChange(related, { revokedAt }, revokedAt));
  }
  const eventIds = [];
  const auditEvents = [];
  for (const revised of revisedRecords) {
    const { id: documentId, ...persistedCredential } = revised.credential;
    credentials.set(documentId, persistedCredential);
    collectionMap[COLLECTIONS.authorizationOutbox].set(revised.event.eventId, revised.event);
    eventIds.push(revised.event.eventId);
    auditEvents.push(createSecurityEventRecord({
      type: "human_credential_revoked",
      churchId: revised.credential.churchId,
      userId: revised.credential.userId,
      applicationCredentialId: revised.credential.applicationCredentialId,
      credentialRevision: revised.credential.authorizationRevision,
    }));
  }
  for (const auditEvent of auditEvents) {
    collectionMap[COLLECTIONS.securityEvents].set(auditEvent.eventId, auditEvent);
  }
  logCommittedSecurityEvents(auditEvents);
  await Promise.all(eventIds.map((eventId) => dispatchAuthorizationOutboxBestEffort(eventId)));
  return eventIds;
};

const issueHumanApiCredential = async ({
  req,
  userId,
  churchId,
  deviceId,
  createdAt = nowIso(),
  lastActivityAt = createdAt,
  parentCredentialId = null,
  handoverExpiresAt = null,
}) => {
  const uid = String(userId || "").trim();
  if (!uid) return null;
  const churchIdTrim = String(churchId || "").trim();
  const deviceIdTrim = deviceId ? String(deviceId).trim() : null;
  const csrfToken = ensureSessionCsrfToken(req);
  const plaintext = `wsh_${randomSecret(32)}`;
  const id = humanApiCredentialDocId(plaintext);
  const credential = {
    credentialHash: hashValue(plaintext),
    userId: uid,
    churchId: churchIdTrim,
    deviceId: deviceIdTrim,
    csrfToken,
    createdAt,
    lastActivityAt,
    revokedAt: null,
    applicationCredentialId: crypto.randomUUID(),
    authorizationRevision: 1,
    lifetimeRevision: 1,
    authorizationUpdatedAt: nowIso(),
    ...(parentCredentialId
      ? { parentCredentialId, handoverExpiresAt, pendingHandover: true }
      : {}),
  };
  const event = applicationCredentialAuthorizationOutboxEvent(credential, credential.authorizationUpdatedAt);
  const db = requireFirestore();
  if (db) {
    await db.runTransaction(async (transaction) => {
      transaction.create(db.collection(COLLECTIONS.humanApiCredentials).doc(id), credential);
      stageAuthorizationOutboxEvent(transaction, db, event);
    });
  } else {
    collectionMap[COLLECTIONS.humanApiCredentials].set(id, credential);
    collectionMap[COLLECTIONS.authorizationOutbox].set(event.eventId, event);
  }
  await dispatchAuthorizationOutboxBestEffort(event.eventId);
  return plaintext;
};

const humanApiCredentialCookieOptions = (maxAge = SESSION_IDLE_TTL_MS) => ({
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV !== "development",
  maxAge: Math.max(0, Math.min(SESSION_IDLE_TTL_MS, maxAge)),
  domain: process.env.AUTH_COOKIE_DOMAIN || undefined,
  path: process.env.AUTH_COOKIE_PATH || "/",
});

const setHumanApiCredentialCookie = (res, token, maxAge = SESSION_IDLE_TTL_MS) => {
  if (res && typeof res.cookie === "function") {
    res.cookie(humanApiCredentialCookieName, token, humanApiCredentialCookieOptions(maxAge));
  }
};

const linkHumanCredentialHandover = async ({
  parentId,
  parentToken,
  childId,
  userId,
  churchId,
  deviceId,
  now = Date.now(),
  expiresAt,
}) => {
  const db = requireFirestore();
  if (db) {
    const parentRef = db.collection(COLLECTIONS.humanApiCredentials).doc(parentId);
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(parentRef);
      if (!snapshot.exists) return false;
      const parent = { id: snapshot.id, ...snapshot.data() };
      if (
        parent.revokedAt ||
        parent.credentialHash !== hashValue(parentToken) ||
        parent.userId !== userId ||
        parent.churchId !== churchId ||
        !humanApiCredentialWithinTtl(parent, now)
      ) return false;
      if (
        parent.pendingReplacementId &&
        Number(new Date(parent.pendingReplacementExpiresAt || "").getTime()) > now
      ) return false;
      if ((parent.deviceId || null) !== (deviceId || null)) return false;
      transaction.update(parentRef, {
        pendingReplacementId: childId,
        pendingReplacementExpiresAt: expiresAt,
      });
      return true;
    });
  }

  const credentials = collectionMap[COLLECTIONS.humanApiCredentials];
  const parent = credentials.get(parentId);
  if (
    !parent || parent.revokedAt ||
    parent.credentialHash !== hashValue(parentToken) ||
    parent.userId !== userId ||
    parent.churchId !== churchId ||
    !humanApiCredentialWithinTtl(parent, now) ||
    (parent.pendingReplacementId &&
      Number(new Date(parent.pendingReplacementExpiresAt || "").getTime()) > now) ||
    (parent.deviceId || null) !== (deviceId || null)
  ) return false;
  credentials.set(parentId, {
    ...parent,
    pendingReplacementId: childId,
    pendingReplacementExpiresAt: expiresAt,
  });
  return true;
};

const confirmHumanCredentialHandover = async ({
  childId,
  childToken,
  now = Date.now(),
}) => {
  const db = requireFirestore();
  if (db) {
    const initialChild = await getDoc(COLLECTIONS.humanApiCredentials, childId);
    const initialParent = initialChild?.parentCredentialId
      ? await getDoc(COLLECTIONS.humanApiCredentials, initialChild.parentCredentialId)
      : null;
    const fenceOperation = initialParent
      ? await restrictiveAuthorizationFences.begin({
          kind: "applicationCredential",
          churchId: initialParent.churchId,
          subjectId: initialParent.applicationCredentialId,
          documentId: initialChild.parentCredentialId,
        })
      : null;
    if (initialParent && !fenceOperation) throw authorizationStateUnavailable();
    const credentials = db.collection(COLLECTIONS.humanApiCredentials);
    const childRef = credentials.doc(childId);
    let result;
    try {
      result = await db.runTransaction(async (transaction) => {
      const childSnapshot = await transaction.get(childRef);
      if (!childSnapshot.exists) return { status: "denied" };
      const child = { id: childSnapshot.id, ...childSnapshot.data() };
      if (
        child.revokedAt ||
        child.credentialHash !== hashValue(childToken) ||
        !child.pendingHandover ||
        Number(new Date(child.handoverExpiresAt || "").getTime()) <= now ||
        !humanApiCredentialWithinTtl(child, now)
      ) return { status: "denied" };
      const parentRef = credentials.doc(child.parentCredentialId);
      const parentSnapshot = await transaction.get(parentRef);
      if (!parentSnapshot.exists) return { status: "denied" };
      const parent = { id: parentSnapshot.id, ...parentSnapshot.data() };
      if (
        initialChild?.parentCredentialId !== parent.id ||
        initialParent?.applicationCredentialId !== parent.applicationCredentialId
      ) throw authorizationStateUnavailable();
      const fenceOperationRef = await restrictiveAuthorizationFences.getForTransaction(
        transaction,
        db,
        fenceOperation,
      );
      if (
        parent.revokedAt ||
        parent.pendingReplacementId !== child.id ||
        Number(new Date(parent.pendingReplacementExpiresAt || "").getTime()) <= now ||
        parent.userId !== child.userId ||
        parent.churchId !== child.churchId ||
        (parent.deviceId || null) !== (child.deviceId || null)
      ) return { status: "denied" };
      const nowIsoValue = new Date(now).toISOString();
      const revisedParent = makeApplicationCredentialAuthorizationChange(parent, {
        revokedAt: new Date(now).toISOString(),
        pendingReplacementId: null,
        pendingReplacementExpiresAt: null,
      }, nowIsoValue);
      const revisedChild = makeApplicationCredentialAuthorizationChange(child, {
        pendingHandover: false,
        parentCredentialId: null,
        handoverExpiresAt: null,
      }, nowIsoValue);
      const auditEvent = createSecurityEventRecord({
        type: "human_credential_handover_confirmed",
        churchId: child.churchId,
        userId: child.userId,
        applicationCredentialId: child.applicationCredentialId || null,
        previousCredentialRevision: applicationCredentialAuthorizationRevision(child),
        credentialRevision: revisedChild.credential.authorizationRevision,
      });
      const { id: _parentDocumentId, ...parentCredentialData } = revisedParent.credential;
      const { id: _childDocumentId, ...childCredentialData } = revisedChild.credential;
      const fencedParentEvent = restrictiveAuthorizationFences.commitInTransaction(
        transaction,
        fenceOperation,
        fenceOperationRef,
        revisedParent.event,
      );
      transaction.update(parentRef, parentCredentialData);
      transaction.update(childRef, childCredentialData);
      stageAuthorizationOutboxEvent(transaction, db, fencedParentEvent);
      stageAuthorizationOutboxEvent(transaction, db, revisedChild.event);
      transaction.set(db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId), auditEvent);
      return {
        status: "confirmed",
        credential: revisedChild.credential,
        eventIds: [fencedParentEvent.eventId, revisedChild.event.eventId],
        auditEvent,
      };
      });
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
      throw error;
    }
    if (result.status !== "confirmed" && fenceOperation) {
      await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
    }
    if (result.status === "confirmed") {
      await Promise.all(result.eventIds.map((eventId) => dispatchAuthorizationOutboxBestEffort(eventId)));
      logCommittedSecurityEvents([result.auditEvent]);
    }
    return result;
  }

  const credentials = collectionMap[COLLECTIONS.humanApiCredentials];
  const childValue = credentials.get(childId);
  const child = childValue ? { id: childId, ...childValue } : null;
  const parent = child?.parentCredentialId
    ? {
        id: child.parentCredentialId,
        ...credentials.get(child.parentCredentialId),
      }
    : null;
  if (
    !child || !parent || child.revokedAt ||
    child.credentialHash !== hashValue(childToken) ||
    !child.pendingHandover ||
    Number(new Date(child.handoverExpiresAt || "").getTime()) <= now ||
    !humanApiCredentialWithinTtl(child, now) ||
    parent.revokedAt || parent.pendingReplacementId !== child.id ||
    Number(new Date(parent.pendingReplacementExpiresAt || "").getTime()) <= now ||
    parent.userId !== child.userId ||
    parent.churchId !== child.churchId ||
    (parent.deviceId || null) !== (child.deviceId || null)
  ) return { status: "denied" };
  const nowIsoValue = new Date(now).toISOString();
  const revisedParent = makeApplicationCredentialAuthorizationChange(parent, {
    revokedAt: nowIsoValue,
    pendingReplacementId: null,
    pendingReplacementExpiresAt: null,
  }, nowIsoValue);
  const revisedChild = makeApplicationCredentialAuthorizationChange(child, {
    pendingHandover: false,
    parentCredentialId: null,
    handoverExpiresAt: null,
  }, nowIsoValue);
  const { id: _parentDocumentId, ...parentCredentialData } = revisedParent.credential;
  const { id: _childDocumentId, ...childCredentialData } = revisedChild.credential;
  credentials.set(parent.id, parentCredentialData);
  credentials.set(child.id, childCredentialData);
  collectionMap[COLLECTIONS.authorizationOutbox].set(revisedParent.event.eventId, revisedParent.event);
  collectionMap[COLLECTIONS.authorizationOutbox].set(revisedChild.event.eventId, revisedChild.event);
  const auditEvent = createSecurityEventRecord({
    type: "human_credential_handover_confirmed",
    churchId: child.churchId,
    userId: child.userId,
    applicationCredentialId: child.applicationCredentialId || null,
    previousCredentialRevision: applicationCredentialAuthorizationRevision(child),
    credentialRevision: revisedChild.credential.authorizationRevision,
  });
  logCommittedSecurityEvents([auditEvent]);
  void dispatchAuthorizationOutboxBestEffort(revisedParent.event.eventId);
  void dispatchAuthorizationOutboxBestEffort(revisedChild.event.eventId);
  return {
    status: "confirmed",
    credential: revisedChild.credential,
    eventIds: [revisedParent.event.eventId, revisedChild.event.eventId],
  };
};

export const appendHumanApiToken = async (req, res, payload, { user, church, device, credentialCreatedAt }) => {
  const previousCredential = parseHumanApiCredential(req);
  let previousRecord = null;
  if (previousCredential) {
    [previousRecord] = await queryDocs(
      COLLECTIONS.humanApiCredentials,
      [{ field: "credentialHash", value: hashValue(previousCredential.token) }],
      { limit: 1 },
    );
  }
  const canHandover = Boolean(
    previousCredential && previousRecord && !previousRecord.revokedAt &&
    humanApiCredentialWithinTtl(previousRecord) &&
    previousRecord.userId === user.uid &&
    previousRecord.churchId === church.churchId &&
    (previousRecord.deviceId || null) === (device?.deviceId || null),
  );
  const issuedCreatedAt = canHandover
    ? previousRecord.createdAt
    : credentialCreatedAt || nowIso();
  const issuedAt = Date.now();
  const inheritedActivityAt = canHandover
    ? new Date(issuedAt).toISOString()
    : issuedCreatedAt;
  const parentLifetime = canHandover
    ? humanApiCredentialLifetime(previousRecord, issuedAt)
    : null;
  const handoverExpiresAt = canHandover
    ? new Date(Math.min(
        issuedAt + HUMAN_CREDENTIAL_HANDOVER_TTL_MS,
        parentLifetime.absoluteExpiresAtMs,
      )).toISOString()
    : null;
  const humanApiToken = await issueHumanApiCredential({
    req,
    userId: user.uid,
    churchId: church.churchId,
    deviceId: device?.deviceId || null,
    createdAt: issuedCreatedAt,
    lastActivityAt: inheritedActivityAt,
    parentCredentialId: canHandover ? previousRecord.id : null,
    handoverExpiresAt,
  });
  if (!humanApiToken) return payload;
  let linked = false;
  if (canHandover) {
    linked = await linkHumanCredentialHandover({
      parentId: previousRecord.id,
      parentToken: previousCredential.token,
      childId: humanApiCredentialDocId(humanApiToken),
      userId: user.uid,
      churchId: church.churchId,
      deviceId: device?.deviceId || null,
      expiresAt: handoverExpiresAt,
    });
    if (!linked) {
      await setDoc(
        COLLECTIONS.humanApiCredentials,
        humanApiCredentialDocId(humanApiToken),
        { revokedAt: nowIso() },
        { merge: true },
      );
      return payload;
    }
  }
  const cookieMaxAge = getHumanCredentialCookieMaxAge({
    createdAt: issuedCreatedAt,
    lastActivityAt: inheritedActivityAt,
  }, {
    now: Date.now(),
    idleTtlMs: SESSION_IDLE_TTL_MS,
    absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
  });
  setHumanApiCredentialCookie(res, humanApiToken, cookieMaxAge);
  return isPackagedElectronCredentialRequest(req)
    ? { ...payload, humanApiToken }
    : payload;
};

/** Resend tag names/values may only use ASCII letters, numbers, underscores, or dashes. */
const sanitizeResendTagPart = (s) =>
  String(s)
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 256);

const createEmailTags = (tags = {}) =>
  Object.entries(tags)
    .filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    )
    .map(([name, value]) => ({
      name: sanitizeResendTagPart(name),
      value: sanitizeResendTagPart(value),
    }))
    .filter(({ name, value }) => name.length > 0 && value.length > 0)
    .slice(0, 10);

let sendEmailForServerTests = null;

const sendEmail = async (payload = {}) => {
  const { timeoutMs, requireProviderAcceptance = false, ...emailPayload } = payload;
  const controller = timeoutMs ? new AbortController() : null;
  let timeoutHandle;
  const send = async () => {
    if (
      process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT === "1" &&
      typeof sendEmailForServerTests === "function"
    ) {
      return sendEmailForServerTests({
        ...emailPayload,
        ...(controller ? { signal: controller.signal } : {}),
      });
    }

    const {
      to,
      subject,
      textBody,
      htmlBody,
      tags = {},
      replyTo,
      fromEmail,
      idempotencyKey,
    } = emailPayload;
    if (resendClient && resendFromEmail) {
      const resendPayload = {
        from: fromEmail || resendNotificationFromEmail || resendFromEmail,
        to: [to],
        subject,
        text: textBody,
        html: htmlBody,
        tags: createEmailTags(tags),
      };
      const normalizedReplyTo = String(replyTo || "").trim();
      if (normalizedReplyTo) {
        resendPayload.reply_to = normalizedReplyTo;
      }
      const response = await resendClient.emails.send(
        resendPayload,
        idempotencyKey || controller
          ? {
              ...(idempotencyKey ? { idempotencyKey } : {}),
              ...(controller ? { signal: controller.signal } : {}),
            }
          : undefined,
      );
      if (response.error) {
        throw new Error(response.error.message || "Could not send email.");
      }
      if (requireProviderAcceptance && !response.data?.id) {
        throw new Error("Email provider did not confirm acceptance.");
      }
      return response.data || null;
    }
    if (requireProviderAcceptance) {
      const error = new Error("Email provider is not configured.");
      error.name = "EmailProviderNotConfiguredError";
      throw error;
    }
    logAuthEvent("log", "email.debug", { to, subject, tags, replyTo });
    return null;
  };

  if (!timeoutMs) return send();
  const timeout = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      const error = new Error("Email provider request timed out.");
      error.name = "TimeoutError";
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([send(), timeout]);
  } finally {
    clearTimeout(timeoutHandle);
  }
};

const buildPairingSetupUrl = (kind, token) => {
  const route = kind === "workstation" ? "/workstation/pair" : "/display/pair";
  return `${APP_BASE_URL}/#${route}?token=${encodeURIComponent(token)}`;
};

const assertValidPairingNotifyEmail = (raw) => {
  const email = normalizeEmail(raw);
  if (!email || !email.includes("@") || email.length > 320) {
    throw httpError(400, "Enter a valid email address.");
  }
  return email;
};

const sendPairingSetupEmailInternal = async ({
  to,
  kind,
  churchName,
  label,
  token,
}) => {
  if (!resendClient || !resendFromEmail) {
    throw httpError(503, "Email is not configured on this server.");
  }
  const normalizedTo = assertValidPairingNotifyEmail(to);
  const setupUrl = buildPairingSetupUrl(kind, token);
  const { html, text } = await renderPairingSetupCodeEmail({
    kind,
    churchName: churchName || "",
    label,
    code: token,
    setupUrl,
    expiresMinutes: PAIRING_EXPIRES_MINUTES,
  });
  const deviceWord = kind === "workstation" ? "Workstation" : "Display";
  await sendEmail({
    to: normalizedTo,
    subject: `${deviceWord} setup: ${label}`,
    textBody: text,
    htmlBody: html,
    fromEmail: resendFromEmail,
    tags: { type: "pairing_setup", kind },
  });
};

const buildInviteUrl = (token) =>
  `${APP_BASE_URL}/invite?token=${encodeURIComponent(token)}`;
const buildRecoveryUrl = (token) =>
  `${APP_BASE_URL}/#/recovery/confirm?token=${encodeURIComponent(token)}`;
const buildResetUrlFromFirebaseLink = (firebaseLink) => {
  try {
    const parsed = new URL(firebaseLink);
    const oobCode = parsed.searchParams.get("oobCode");
    if (!oobCode) return firebaseLink;
    return `${APP_BASE_URL}/#/auth/reset?oobCode=${encodeURIComponent(oobCode)}`;
  } catch {
    return firebaseLink;
  }
};

const getWebhookPayloadString = (req) => {
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  return JSON.stringify(req.body || {});
};

const resendWebhookEventDetails = (event) => {
  switch (event.type) {
    case "email.bounced":
      return event.data?.bounce ?? null;
    case "email.failed":
      return event.data?.failed ?? null;
    case "email.suppressed":
      return event.data?.suppressed ?? null;
    case "email.clicked":
      return event.data?.click ?? null;
    default:
      return null;
  }
};

const verifyResendWebhook = (req) => {
  if (!resendClient || !resendWebhookSecret) {
    throw httpError(503, "Resend webhooks are not configured on this server.");
  }

  return resendClient.webhooks.verify({
    payload: getWebhookPayloadString(req),
    headers: new Headers({
      "svix-id": String(req.headers["svix-id"] || ""),
      "svix-timestamp": String(req.headers["svix-timestamp"] || ""),
      "svix-signature": String(req.headers["svix-signature"] || ""),
    }),
    webhookSecret: resendWebhookSecret,
  });
};

const createWebhookDeliveryEventId = (deliveryId) =>
  `event_resend_${hashValue(deliveryId).slice(0, 24)}`;

const getBearerToken = (req) => {
  const header = String(req.headers.authorization || "");
  if (!header.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  return header.slice(7).trim();
};

let firebaseAuthForServerTests = null;

const requireFirebaseAdmin = () => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT === "1" && firebaseAuthForServerTests) {
    return firebaseAuthForServerTests;
  }
  if (!firebaseRuntime?.auth) {
    throw httpError(503, "Firebase Auth is not configured on this server.");
  }
  return firebaseRuntime.auth;
};

const requireFirestore = () =>
  firestoreTestOverride || firebaseRuntime?.db || null;

const getRealtimeDatabase = () =>
  realtimeDatabaseTestOverride || firebaseRuntime?.rtdb || null;

const loadAuthorizationEventForFence = async (scope) => {
  const collectionName = scope.kind === "membership"
    ? COLLECTIONS.memberships
    : scope.kind === "applicationCredential"
      ? COLLECTIONS.humanApiCredentials
      : scope.kind === "trustedDevice"
        ? COLLECTIONS.trustedHumanDevices
        : scope.collectionName;
  if (!collectionName) return null;
  const documentId = scope.documentId || scope.subjectId;
  const document = await getDoc(collectionName, documentId);
  if (!document) return null;
  const record = { ...document, id: document.id || scope.subjectId };
  return scope.kind === "membership"
    ? membershipAuthorizationOutboxEvent(record)
    : scope.kind === "applicationCredential"
      ? applicationCredentialAuthorizationOutboxEvent(record)
      : scope.kind === "trustedDevice"
        ? trustedDeviceAuthorizationOutboxEvent(scope.subjectId, record, scope.churchId)
        : deviceAuthorizationOutboxEvent(scope.subjectId, record);
};

const restrictiveAuthorizationFences = createRestrictiveAuthorizationFenceCoordinator({
  getFirestore: requireFirestore,
  getRealtimeDatabase,
  loadAuthorizationEvent: loadAuthorizationEventForFence,
  logger: (entry) => logAuthEvent("warn", entry.event, entry),
});

const authorizationOutboxWorker = createAuthorizationOutboxWorker({
  getFirestore: requireFirestore,
  getRealtimeDatabase,
  finalizeRestrictiveFence: restrictiveAuthorizationFences.finalizeEvent,
  recoverRestrictiveFences: restrictiveAuthorizationFences.recoverDue,
  logger: (entry) => logAuthEvent("warn", entry.event, entry),
});
const realtimeStaleDataCleanup = createRealtimeStaleDataCleanup({
  getFirestore: requireFirestore,
  getRealtimeDatabase,
  logger: (entry) => logAuthEvent("warn", entry.event, entry),
});

export const startAuthorizationOutboxRecovery = () => authorizationOutboxWorker.start();
export const stopAuthorizationOutboxRecovery = () => authorizationOutboxWorker.stop();
export const startRealtimeStaleDataCleanup = () => realtimeStaleDataCleanup.start();
export const stopRealtimeStaleDataCleanup = () => realtimeStaleDataCleanup.stop();
export const dispatchAuthorizationOutboxEvent = (eventId) =>
  authorizationOutboxWorker.processEvent(eventId);

const membershipAuthorizationOutboxEvent = (membership, updatedAt = nowIso()) => {
  const membershipId = membership.membershipId || membership.id ||
    `${membership.churchId}_${membership.userId}`;
  return buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId: membership.churchId,
    subjectId: membershipId,
    revision: membershipPermissionRevision(membership),
    record: buildMembershipAuthorizationRecord({ membership, membershipId, updatedAt }),
    createdAt: updatedAt,
  });
};

const deviceAuthorizationOutboxEvent = (deviceId, device, updatedAt = nowIso()) => {
  const revision = Number.isSafeInteger(device?.deviceRevision) && device.deviceRevision > 0
    ? device.deviceRevision : 1;
  return buildAuthorizationOutboxEvent({
    kind: "device",
    churchId: device.churchId,
    subjectId: deviceId,
    revision,
    record: buildDeviceAuthorizationRecord({ deviceId, device, revision, updatedAt }),
    createdAt: updatedAt,
  });
};

const trustedDeviceAuthorizationOutboxEvent = (deviceId, device, churchId, updatedAt = nowIso()) => {
  const revision = Number.isSafeInteger(device.authorizationRevision) && device.authorizationRevision > 0
    ? device.authorizationRevision : 1;
  return buildAuthorizationOutboxEvent({
    kind: "trustedDevice",
    churchId,
    subjectId: deviceId,
    revision,
    record: buildTrustedDeviceAuthorizationRecord({ deviceId, device, revision, updatedAt }),
    createdAt: updatedAt,
  });
};

const makeDeviceAuthorizationChange = (deviceId, device, changes, updatedAt = nowIso()) => {
  const next = {
    ...device,
    ...changes,
    deviceRevision: nextDeviceAuthorizationRevision(device),
    authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
    authorizationUpdatedAt: updatedAt,
  };
  return { device: next, event: deviceAuthorizationOutboxEvent(deviceId, next, updatedAt) };
};

const updateDeviceAuthorization = async ({
  collectionName,
  deviceId,
  churchId,
  actorUid = null,
  changes,
  auditType,
}) => {
  const db = requireFirestore();
  const preMutationDevice = await getDoc(collectionName, deviceId);
  if (!preMutationDevice || preMutationDevice.churchId !== churchId) throw httpError(404, "Device not found");
  const fenceOperation = db
    ? await restrictiveAuthorizationFences.begin({
        kind: "device",
        churchId,
        subjectId: deviceId,
        collectionName,
      })
    : null;
  if (db && !fenceOperation) throw authorizationStateUnavailable();
  let result;
  if (db) {
    try {
      result = await db.runTransaction(async (transaction) => {
      const deviceRef = db.collection(collectionName).doc(deviceId);
      const snapshot = await transaction.get(deviceRef);
      const fenceOperationRef = await restrictiveAuthorizationFences.getForTransaction(
        transaction,
        db,
        fenceOperation,
      );
      if (!snapshot.exists || snapshot.data().churchId !== churchId) {
        throw httpError(404, "Device not found");
      }
      const previous = snapshot.data();
      if (previous.status === "revoked" && changes.status === "revoked") {
        const event = deviceAuthorizationOutboxEvent(deviceId, previous);
        const outboxRef = db.collection(COLLECTIONS.authorizationOutbox).doc(event.eventId);
        const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
          transaction,
          fenceOperation,
          fenceOperationRef,
          event,
        );
        transaction.set(outboxRef, fencedEvent);
        return {
          eventId: event.eventId,
          event: fencedEvent,
          auditEvent: null,
        };
      }
      const authUid = buildRealtimeAuthUid({
        sessionKind: collectionName === COLLECTIONS.displayDevices ? SESSION_KIND_DISPLAY : SESSION_KIND_WORKSTATION,
        deviceId,
      });
      const revised = makeDeviceAuthorizationChange(deviceId, previous, { ...changes, authUid });
      const auditEvent = createSecurityEventRecord({
        type: auditType,
        churchId,
        userId: actorUid,
        deviceId,
        previousDeviceRevision: Number.isSafeInteger(previous.deviceRevision) ? previous.deviceRevision : 1,
        deviceRevision: revised.device.deviceRevision,
      });
      const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
        transaction,
        fenceOperation,
        fenceOperationRef,
        revised.event,
      );
      transaction.update(deviceRef, revised.device);
      stageAuthorizationOutboxEvent(transaction, db, fencedEvent);
      transaction.set(db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId), auditEvent);
      return { eventId: fencedEvent.eventId, event: fencedEvent, auditEvent };
      });
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
      throw error;
    }
  } else {
    const current = await getDoc(collectionName, deviceId);
    if (!current || current.churchId !== churchId) throw httpError(404, "Device not found");
    if (current.status === "revoked" && changes.status === "revoked") {
      const event = deviceAuthorizationOutboxEvent(deviceId, current);
      const existing = await getDoc(COLLECTIONS.authorizationOutbox, event.eventId);
      if (!existing) await setDoc(COLLECTIONS.authorizationOutbox, event.eventId, event);
      result = {
        eventId: event.eventId,
        event: existing || event,
        auditEvent: null,
      };
    } else {
      const authUid = buildRealtimeAuthUid({
        sessionKind: collectionName === COLLECTIONS.displayDevices ? SESSION_KIND_DISPLAY : SESSION_KIND_WORKSTATION,
        deviceId,
      });
      const revised = makeDeviceAuthorizationChange(deviceId, current, { ...changes, authUid });
      const auditEvent = createSecurityEventRecord({
        type: auditType,
        churchId,
        userId: actorUid,
        deviceId,
        previousDeviceRevision: Number.isSafeInteger(current.deviceRevision) ? current.deviceRevision : 1,
        deviceRevision: revised.device.deviceRevision,
      });
      await setDoc(collectionName, deviceId, revised.device);
      await setDoc(COLLECTIONS.authorizationOutbox, revised.event.eventId, revised.event);
      await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
      result = { eventId: revised.event.eventId, event: revised.event, auditEvent };
    }
  }
  await dispatchAuthorizationOutboxBestEffort(result?.eventId);
  if (result?.auditEvent) logCommittedSecurityEvents([result.auditEvent]);
  if (!result?.event) return { ...result, propagationStatus: "already-revoked" };
  try {
    await ensureAuthorizationRecordReady(result.event);
    return { ...result, propagationStatus: "delivered" };
  } catch (error) {
    logAuthEvent("warn", "authorization.device_revocation_pending", {
      eventId: result.eventId,
      deviceId,
      errorCode: String(error?.code || error?.name || "propagation_pending").slice(0, 64),
    });
    return { ...result, propagationStatus: "pending" };
  }
};

const makeMembershipAuthorizationChange = (membership, changes, updatedAt = nowIso()) => {
  const currentState = resolveMembershipAuthorizationState(membership);
  if (!currentState.valid) throw authorizationStateUnavailable();
  const authorizationState = changes.authorizationState ||
    (currentState.source === "shadow-prepared"
      ? createLegacyAuthoritativeMembershipState()
      : membership.authorizationState || createLegacyAuthoritativeMembershipState());
  const next = {
    ...membership,
    ...changes,
    authorizationState,
    membershipId: membership.membershipId || membership.id ||
      `${changes.churchId || membership.churchId}_${changes.userId || membership.userId}`,
    permissionsRevision: nextMembershipPermissionRevision(membership),
    authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
    authorizationUpdatedAt: updatedAt,
  };
  return {
    membership: next,
    event: membershipAuthorizationOutboxEvent(next, updatedAt),
  };
};

const makeRecoveryMembershipAuthorizationChange = ({
  membership,
  changes,
  church,
  actorId,
  recoveryId,
  updatedAt = nowIso(),
}) => {
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) throw authorizationStateUnavailable();
  if (state.source !== "grant-authoritative") {
    return makeMembershipAuthorizationChange(membership, {
      ...changes,
      authorizationState: createLegacyAuthoritativeMembershipState(),
    }, updatedAt);
  }
  if (!Array.isArray(membership.authorizationGrants) || !church || church.status !== CHURCH_STATUS_ACTIVE) {
    throw authorizationStateUnavailable();
  }
  const ownership = {
    churches: { [membership.churchId || changes.churchId]: church },
    teams: {}, categories: {}, positions: {}, serviceTypes: {},
  };
  const churchId = membership.churchId || changes.churchId;
  const hasValidAdministratorGrant = membership.authorizationGrants.some((grant) =>
    grant?.capability === "church.admin" && grant?.scope?.type === "church" && grant.scope.id === churchId &&
    validateAuthorizationGrant(grant, churchId, ownership, Date.parse(updatedAt)).valid);
  let grants = membership.authorizationGrants;
  if (!hasValidAdministratorGrant) {
    const grantId = `g_recovery_${hashValue(`${churchId}\0${membership.membershipId || membership.id || ""}\0${recoveryId}`).slice(0, 40)}`;
    if (grants.some((grant) => grant?.id === grantId)) throw authorizationStateUnavailable();
    const actor = actorId || "account-recovery";
    const grant = {
      id: grantId,
      capability: "church.admin",
      scope: { type: "church", id: churchId },
      status: "active",
      grantRevision: 1,
      provenance: { type: "account-recovery", actorId: actor },
      createdAt: updatedAt,
      updatedAt,
      createdBy: actor,
      updatedBy: actor,
    };
    if (!validateAuthorizationGrant(grant, churchId, ownership, Date.parse(updatedAt)).valid) {
      throw authorizationStateUnavailable();
    }
    grants = [...grants, grant];
  }
  const { preparedPermissionRevision: _preparedPermissionRevision, preparedAt: _preparedAt,
    preparedBy: _preparedBy, ...authoritativeState } = state.state;
  return makeMembershipAuthorizationChange(membership, {
    ...changes,
    authorizationGrants: grants,
    authorizationState: {
      ...authoritativeState,
      source: "grant-authoritative",
      grantSchemaVersion: authoritativeState.grantSchemaVersion || 1,
      migrationVersion: authoritativeState.migrationVersion || 1,
      updatedAt,
      updatedBy: actorId || "account-recovery",
    },
  }, updatedAt);
};

const prepareInviteMembershipAuthorization = (previousMembership, updatedAt = nowIso()) => {
  const legacyState = createLegacyAuthoritativeMembershipState();
  if (!previousMembership) return { fields: { authorizationState: legacyState }, revokedGrantCount: 0 };
  const state = resolveMembershipAuthorizationState(previousMembership);
  if (!state.valid) throw authorizationStateUnavailable();
  const grants = previousMembership.authorizationGrants;
  if (state.source === "grant-authoritative" && !Array.isArray(grants)) throw authorizationStateUnavailable();
  if (state.source !== "grant-authoritative") {
    return {
      fields: {
        authorizationState: legacyState,
        ...(Array.isArray(grants) ? { authorizationGrants: grants } : {}),
      },
      revokedGrantCount: 0,
    };
  }
  const revokedBy = "system:invitation-reactivation";
  let revokedGrantCount = 0;
  const authorizationGrants = grants.map((grant) => {
    if (!grant || typeof grant !== "object" || Array.isArray(grant) || grant.status !== "active") return grant;
    revokedGrantCount += 1;
    return {
      ...grant,
      status: "revoked",
      grantRevision: (Number.isSafeInteger(grant.grantRevision) ? grant.grantRevision : 1) + 1,
      revokedAt: updatedAt,
      revokedBy,
      updatedAt,
      updatedBy: revokedBy,
    };
  });
  return {
    fields: { authorizationState: legacyState, authorizationGrants },
    revokedGrantCount,
  };
};

const stageAuthorizationOutboxEvent = (transaction, db, event) => {
  transaction.create(
    db.collection(COLLECTIONS.authorizationOutbox).doc(event.eventId),
    event,
  );
};

const dispatchAuthorizationOutboxBestEffort = async (eventId) => {
  if (!eventId || !requireFirestore()) return;
  try {
    await dispatchAuthorizationOutboxEvent(eventId);
  } catch (error) {
    logAuthEvent("warn", "authorization.outbox.immediate_delivery_failed", {
      eventId,
      errorCode: String(error?.code || error?.name || "delivery_failed").slice(0, 64),
    });
  }
};

const authorizationStateUnavailable = () => {
  const error = httpError(503, "Current live authorization is still being synchronized.");
  error.code = "AUTHORIZATION_UNAVAILABLE";
  return error;
};

const authorizationPropagationFor = async (eventId) => {
  if (!eventId) return { status: "not-applicable" };
  if (!requireFirestore()) return { status: "not-applicable" };
  try {
    const event = await getDoc(COLLECTIONS.authorizationOutbox, eventId);
    if (event?.status === "delivered") return { status: "delivered" };
    return {
      status: event?.status === "blocked" ? "blocked" : "pending",
      eventId,
    };
  } catch {
    return { status: "pending", eventId };
  }
};

const ensureAuthorizationRecordReady = async (event) => {
  const db = requireFirestore();
  const rtdb = getRealtimeDatabase();
  if (!db || !rtdb || !event?.eventId || !event?.path || !event?.record) {
    throw authorizationStateUnavailable();
  }
  const outboxRef = db.collection(COLLECTIONS.authorizationOutbox).doc(event.eventId);
  let outboxSnapshot = await outboxRef.get();
  if (!outboxSnapshot.exists) throw authorizationStateUnavailable();
  if (outboxSnapshot.data()?.status !== "delivered") {
    await dispatchAuthorizationOutboxBestEffort(event.eventId);
    outboxSnapshot = await outboxRef.get();
  }
  if (!outboxSnapshot.exists || outboxSnapshot.data()?.status !== "delivered") {
    throw authorizationStateUnavailable();
  }
  let snapshot = await rtdb.ref(event.path).get();
  let current = snapshot?.val?.() ?? null;
  let comparison = compareAuthorizationRecordRevision({ current, incoming: event.record, kind: event.kind });
  if (comparison.action === "apply") {
    // A delivered acknowledgement is not evidence that the row is still there.
    // Re-arm the durable event so missing or stale RTDB state can self-repair.
    await db.runTransaction(async (transaction) => {
      const fresh = await transaction.get(outboxRef);
      if (!fresh.exists || fresh.data()?.status === "blocked") return;
      transaction.update(outboxRef, {
        status: "pending",
        attempts: 0,
        nextAttemptAt: nowIso(),
        leaseToken: null,
        leaseUntil: null,
        lastErrorCode: null,
        updatedAt: nowIso(),
      });
    });
    await dispatchAuthorizationOutboxBestEffort(event.eventId);
    outboxSnapshot = await outboxRef.get();
    snapshot = await rtdb.ref(event.path).get();
    current = snapshot?.val?.() ?? null;
    comparison = compareAuthorizationRecordRevision({ current, incoming: event.record, kind: event.kind });
  }
  if (outboxSnapshot.data()?.status !== "delivered" || comparison.action !== "already-applied") {
    throw authorizationStateUnavailable();
  }
};

const ensureTrustedDeviceAuthorizationReady = async ({ userId, deviceId, churchId }) => {
  const db = requireFirestore();
  if (!db || !userId || !deviceId || !churchId) throw authorizationStateUnavailable();
  const deviceRef = db.collection(COLLECTIONS.trustedHumanDevices).doc(deviceId);
  const prepared = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(deviceRef);
    if (!snapshot.exists) return null;
    const stored = snapshot.data();
    if (stored.userId !== userId || stored.revokedAt) return null;
    const revision = Number.isSafeInteger(stored.authorizationRevision) && stored.authorizationRevision > 0
      ? stored.authorizationRevision : 1;
    const device = { ...stored, authorizationRevision: revision };
    const event = trustedDeviceAuthorizationOutboxEvent(deviceId, device, churchId, nowIso());
    const eventRef = db.collection(COLLECTIONS.authorizationOutbox).doc(event.eventId);
    const eventSnapshot = await transaction.get(eventRef);
    if (eventSnapshot.exists) {
      const comparison = compareAuthorizationRecordRevision({
        current: eventSnapshot.data()?.record,
        incoming: event.record,
        kind: "trustedDevice",
      });
      if (comparison.action === "conflict") throw authorizationStateUnavailable();
    } else {
      transaction.create(eventRef, event);
    }
    if (stored.authorizationRevision !== revision) {
      transaction.update(deviceRef, { authorizationRevision: revision });
    }
    return { device, event };
  });
  if (!prepared) throw httpError(401, "Authentication required.");
  await ensureAuthorizationRecordReady(prepared.event);
  return { ...prepared.device, deviceId };
};

const assertHardenedHumanTokenAuthorityIsCurrent = async ({
  db,
  resolution,
  userId,
  churchId,
  membership,
  credentialClaims,
  trustedDevice,
  transaction: suppliedTransaction = null,
  currentMembership: suppliedMembership = null,
}) => {
  if (!db || !resolution?.id || !resolution.rawToken || !membership?.membershipId ||
      !credentialClaims?.applicationCredentialId || !trustedDevice?.deviceId) {
    throw authorizationStateUnavailable();
  }
  const verifyInTransaction = async (transaction) => {
    const credentialRef = db.collection(COLLECTIONS.humanApiCredentials).doc(resolution.id);
    const trustedDeviceRef = db.collection(COLLECTIONS.trustedHumanDevices).doc(trustedDevice.deviceId);
    const membershipRead = suppliedMembership ? Promise.resolve(null) : transaction.get(
      db.collection(COLLECTIONS.memberships).doc(membership.membershipId),
    );
    const [credentialSnapshot, membershipSnapshot, deviceSnapshot] = await Promise.all([
      transaction.get(credentialRef),
      membershipRead,
      transaction.get(trustedDeviceRef),
    ]);
    if (!credentialSnapshot.exists) throw httpError(401, "Authentication required.");
    const credential = credentialSnapshot.data();
    if (
      credential.credentialHash !== hashValue(resolution.rawToken) ||
      credential.revokedAt || credential.pendingHandover || !humanApiCredentialWithinTtl(credential) ||
      credential.userId !== userId || credential.churchId !== churchId ||
      credential.deviceId !== trustedDevice.deviceId
    ) {
      throw httpError(401, "Authentication required.");
    }
    if (!suppliedMembership && !membershipSnapshot?.exists) throw httpError(403, "Current membership access is not available.");
    const currentMembership = suppliedMembership || membershipSnapshot.data();
    if (currentMembership.status !== "active" || currentMembership.churchId !== churchId || currentMembership.userId !== userId) {
      throw httpError(403, "Current membership access is not available.");
    }
    if (!deviceSnapshot.exists) throw httpError(401, "Authentication required.");
    const currentDevice = deviceSnapshot.data();
    if (currentDevice.userId !== userId || currentDevice.revokedAt) {
      throw httpError(401, "Authentication required.");
    }
    if (
      credential.applicationCredentialId !== credentialClaims.applicationCredentialId ||
      applicationCredentialAuthorizationRevision(credential) !== credentialClaims.applicationCredentialRevision ||
      currentMembership.permissionsRevision !== membership.permissionsRevision ||
      currentDevice.authorizationRevision !== trustedDevice.authorizationRevision
    ) {
      throw authorizationStateUnavailable();
    }
    return true;
  };
  return suppliedTransaction
    ? verifyInTransaction(suppliedTransaction)
    : db.runTransaction(verifyInTransaction);
};

const assertHardenedDeviceTokenAuthorityIsCurrent = async ({
  db,
  collectionName,
  deviceId,
  churchId,
  deviceRevision,
  authUid,
  outputId,
}) => {
  if (!db || !collectionName || !deviceId || !churchId || !Number.isSafeInteger(deviceRevision)) {
    throw authorizationStateUnavailable();
  }
  return db.runTransaction(async (transaction) => {
    const ref = db.collection(collectionName).doc(deviceId);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw httpError(401, "Authentication required.");
    const current = snapshot.data();
    if (current.status !== "active" || current.revokedAt || current.churchId !== churchId) {
      throw httpError(401, "Authentication required.");
    }
    if (
      current.deviceRevision !== deviceRevision || current.authUid !== authUid ||
      (collectionName === COLLECTIONS.displayDevices && (current.outputId || null) !== (outputId || null))
    ) {
      throw authorizationStateUnavailable();
    }
    return true;
  });
};

let authReadObserverForServerTests = null;

export const setAuthReadObserverForServerTests = (observer) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setAuthReadObserverForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  authReadObserverForServerTests =
    typeof observer === "function" ? observer : null;
};

export const setServerFirestoreForTests = (db) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setServerFirestoreForTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  firestoreTestOverride = db || null;
};

export const setServerRealtimeDatabaseForTests = (database) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setServerRealtimeDatabaseForTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  realtimeDatabaseTestOverride = database || null;
};

const readDeviceFingerprint = (body = {}) =>
  hashValue(
    JSON.stringify({
      deviceId: body.deviceId || "",
      userAgent: body.userAgent || "",
      platform: body.platform || "",
    }),
  );

/** Firestore TTL: policy on `desktopAuthRequests.ttlExpireAt` (Timestamp) — configure in Firebase console. */
const desktopAuthTtlExpireAtActive = (expiresAtIso) => {
  const ms = new Date(String(expiresAtIso || "")).getTime();
  const base = Number.isFinite(ms) ? ms : Date.now();
  return Timestamp.fromMillis(base + DESKTOP_AUTH_IN_FLIGHT_TTL_BUFFER_MS);
};

const desktopAuthTtlExpireAtAfterTerminal = () =>
  Timestamp.fromMillis(Date.now() + DESKTOP_AUTH_DOC_PURGE_AFTER_MS);

const finalizeDesktopAuthAfterEmailVerification = async ({ challenge }) => {
  const desktopAuthId = String(challenge?.desktopAuthId || "").trim();
  if (!desktopAuthId) {
    return;
  }
  const desk = await getDoc(COLLECTIONS.desktopAuthRequests, desktopAuthId);
  if (!desk) {
    return;
  }
  if (desk.status !== DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE) {
    return;
  }
  if (String(desk.pendingAuthId || "") !== String(challenge.pendingAuthId)) {
    return;
  }
  if (String(desk.userId || "") !== String(challenge.userId)) {
    return;
  }
  await setDoc(
    COLLECTIONS.desktopAuthRequests,
    desktopAuthId,
    {
      status: DESKTOP_AUTH_STATUS_COMPLETED,
      secretHash: null,
      exchangeCodeHash: null,
      exchangeCodeExpiresAt: null,
      exchangeCodePlaintext: null,
      pendingAuthId: null,
      completedAt: nowIso(),
      ttlExpireAt: desktopAuthTtlExpireAtAfterTerminal(),
    },
    { merge: true },
  );
};

const sessionExpired = (authSession) =>
  !Number.isFinite(authSession?.issuedAt) ||
  authSession.issuedAt <= 0 ||
  Date.now() - authSession.issuedAt >= SESSION_ABSOLUTE_TTL_MS;

const ensureSessionCsrfToken = (req) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = randomSecret(24);
  }
  return req.session.csrfToken;
};

/**
 * CSRF for mutating routes that already require an authenticated session.
 * If there is no session auth yet, we skip (caller must enforce auth first).
 */
const assertCsrf = async (req) => {
  if (
    req.appSession?.sessionKind === SESSION_KIND_WORKSTATION &&
    req.appSession.workstationTokenProvided === true
  ) {
    logAuthEvent("log", "auth.csrf.workstation_token.accepted", {
      sessionKind: SESSION_KIND_WORKSTATION,
    });
    return;
  }

  let humanBootstrap;
  try {
    humanBootstrap = await resolveHumanBootstrap(req);
  } catch (error) {
    const failure = authorizationHttpFailure(error);
    throw httpError(failure.statusCode, failure.message, failure.code);
  }
  const presentedCredential = parseHumanApiCredential(req);
  if (presentedCredential && !humanBootstrap) {
    throw httpError(401, "Authentication required.", "AUTHENTICATION_REQUIRED");
  }
  if (humanBootstrap) {
    const expected = humanBootstrap.csrfToken;
    const provided = String(req.headers["x-csrf-token"] || "").trim();
    if (!expected || !provided || provided !== expected) {
      logAuthEvent("warn", "auth.csrf.rejected", {
        sessionKind: SESSION_KIND_HUMAN,
        source: parseHumanApiCredential(req)?.source || "session",
      });
      throw httpError(
        403,
        "Could not verify this request.",
        "AUTH_CSRF_MISMATCH",
      );
    }
    return;
  }
  if (!req.session?.auth) return;
  const expected = ensureSessionCsrfToken(req);
  const provided = String(req.headers["x-csrf-token"] || "").trim();
  if (!provided || provided !== expected) {
    logAuthEvent("warn", "auth.csrf.rejected", {
      sessionKind: req.session.auth.sessionKind || "unknown",
      source: "session",
    });
    throw httpError(
      403,
      "Could not verify this request.",
      "AUTH_CSRF_MISMATCH",
    );
  }
  if (req.session.auth.sessionKind === SESSION_KIND_WORKSTATION) {
    logAuthEvent("log", "auth.csrf.workstation_session.accepted", {
      sessionKind: SESSION_KIND_WORKSTATION,
    });
  }
};

export const getDoc = async (collectionName, id) => {
  authReadObserverForServerTests?.({ type: "getDoc", collectionName, id });
  const db = requireFirestore();
  if (db) {
    const snapshot = await db.collection(collectionName).doc(id).get();
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  }
  const item = collectionMap[collectionName].get(id);
  return item ? { id, ...item } : null;
};

export const setDoc = async (
  collectionName,
  id,
  data,
  { merge = false } = {},
) => {
  const db = requireFirestore();
  const indexContact = collectionName === COLLECTIONS.teamRosterMembers
    && process.env.AUTH_VOLUNTEER_PORTAL_SECRET && (!merge || changesVolunteerContactOwnership(data));
  if (db) {
    const ref = db.collection(collectionName).doc(id);
    if (indexContact) {
      await db.runTransaction(async (transaction) => {
        const current = merge ? (await transaction.get(ref)).data() || {} : {};
        transaction.set(ref, { ...data, ...volunteerContactIndexFields({ ...current, ...data }, process.env.AUTH_VOLUNTEER_PORTAL_SECRET) }, { merge });
      });
    } else await ref.set(data, { merge });
    return;
  }
  const store = collectionMap[collectionName];
  const current = store.get(id) || {};
  const next = merge ? { ...current, ...data } : { ...data };
  store.set(id, indexContact ? { ...next, ...volunteerContactIndexFields(next, process.env.AUTH_VOLUNTEER_PORTAL_SECRET) } : next);
};

/**
 * Replace named top-level fields outright.
 *
 * `setDoc(..., { merge: true })` deep-merges nested maps, so a map with keys
 * *removed* merges the old keys straight back. That silently defeats any prune:
 * the write looks correct and the stale entries survive. Firestore's `update`
 * replaces a named field wholesale, which is what pruning needs.
 *
 * The in-memory store shallow-merges, so it already behaved this way — which is
 * exactly why the difference is invisible to a test suite that runs in memory.
 */
const updateDocFields = async (
  collectionName,
  id,
  data,
  { transaction = null, deleteFields = [] } = {},
) => {
  const db = requireFirestore();
  const indexContact = collectionName === COLLECTIONS.teamRosterMembers
    && process.env.AUTH_VOLUNTEER_PORTAL_SECRET && changesVolunteerContactOwnership(data);
  if (db) {
    const ref = db.collection(collectionName).doc(id);
    if (indexContact) {
      const write = async (tx) => {
        const current = (await tx.get(ref)).data() || {};
        const indexedSource = { ...current, ...data };
        deleteFields.forEach((field) => { delete indexedSource[field]; });
        const update = {
          ...data,
          ...volunteerContactIndexFields(indexedSource, process.env.AUTH_VOLUNTEER_PORTAL_SECRET),
        };
        deleteFields.forEach((field) => { update[field] = FieldValue.delete(); });
        tx.update(ref, update);
      };
      if (transaction) await write(transaction);
      else await db.runTransaction(write);
    } else {
      const update = { ...data };
      deleteFields.forEach((field) => { update[field] = FieldValue.delete(); });
      if (transaction) transaction.update(ref, update);
      else await ref.update(update);
    }
    return;
  }
  const store = collectionMap[collectionName];
  const current = store.get(id) || {};
  const next = { ...current, ...data };
  deleteFields.forEach((field) => { delete next[field]; });
  store.set(id, indexContact ? { ...next, ...volunteerContactIndexFields(next, process.env.AUTH_VOLUNTEER_PORTAL_SECRET) } : next);
};

/**
 * Add or remove individual keys inside a nested map field, without reading it.
 *
 * The read-modify-write this replaces is the bug it exists to prevent. Writing a
 * whole map back means every key the writer read is re-asserted: anything added
 * in between is erased, and anything *deleted* in between comes back. For a map
 * used as a work queue — write a key, email it, delete it — both directions are
 * live, and the gap is the seconds an email send takes.
 *
 * Firestore addresses each key on its own via `FieldPath` segments, so keys are
 * never parsed for dots and concurrent writers touching different keys cannot
 * clobber each other. The in-memory store is single-threaded, so a merge of the
 * nested map is equivalent there.
 *
 * `fields` piggybacks plain top-level replacements onto the same write, so a
 * marker and the keys it accounts for move together.
 */
const updateDocMapKeys = async (
  collectionName,
  id,
  field,
  { set = {}, remove = [], removePaths = [], fields = {}, transaction = null } = {},
) => {
  const setEntries = Object.entries(set);
  const fieldEntries = Object.entries(fields);
  if (
    setEntries.length === 0 &&
    remove.length === 0 &&
    removePaths.length === 0 &&
    fieldEntries.length === 0
  ) {
    return;
  }
  const db = requireFirestore();
  const indexContact = collectionName === COLLECTIONS.teamRosterMembers
    && process.env.AUTH_VOLUNTEER_PORTAL_SECRET && changesVolunteerContactOwnership(fields);
  if (db) {
    const args = [];
    setEntries.forEach(([key, value]) =>
      args.push(new FieldPath(field, key), value),
    );
    remove.forEach((key) =>
      args.push(new FieldPath(field, key), FieldValue.delete()),
    );
    removePaths.forEach((path) =>
      args.push(new FieldPath(field, ...path), FieldValue.delete()),
    );
    fieldEntries.filter(([key]) => !indexContact || !["volunteerContactKeys", "volunteerContactKeyId"].includes(key))
      .forEach(([key, value]) => args.push(key, value));
    const ref = db.collection(collectionName).doc(id);
    if (indexContact) {
      const write = async (tx) => {
        const current = (await tx.get(ref)).data() || {};
        const indexed = volunteerContactIndexFields({ ...current, ...fields }, process.env.AUTH_VOLUNTEER_PORTAL_SECRET);
        tx.update(ref, ...args, ...Object.entries(indexed).flat());
      };
      if (transaction) await write(transaction);
      else await db.runTransaction(write);
    } else if (transaction) transaction.update(ref, ...args);
    else await ref.update(...args);
    return;
  }
  const store = collectionMap[collectionName];
  const current = store.get(id);
  if (!current) return;
  const nextMap = { ...(current[field] || {}) };
  setEntries.forEach(([key, value]) => {
    nextMap[key] = value;
  });
  remove.forEach((key) => {
    delete nextMap[key];
  });
  removePaths.forEach((path) => {
    let cursor = nextMap;
    for (const key of path.slice(0, -1)) {
      cursor = cursor?.[key];
      if (!cursor || typeof cursor !== "object") return;
    }
    if (path.length) delete cursor[path[path.length - 1]];
  });
  const next = { ...current, ...fields, [field]: nextMap };
  store.set(id, indexContact ? { ...next, ...volunteerContactIndexFields(next, process.env.AUTH_VOLUNTEER_PORTAL_SECRET) } : next);
};

export const deleteDoc = async (collectionName, id) => {
  const db = requireFirestore();
  if (db) {
    await db.collection(collectionName).doc(id).delete();
    return;
  }
  collectionMap[collectionName].delete(id);
};

const BOARD_POST_OWNER_CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const normalizeBoardParticipantIdForCredential = (value) =>
  typeof value === "string" ? value.trim().slice(0, 120) : "";
const boardPostOwnerCredentialRecordId = ({ aliasId, boardId, postDocId }) =>
  hashValue(`${aliasId}\u0000${boardId}\u0000${postDocId}`);

export const storeBoardPostOwnerCredential = async ({
  aliasId,
  boardId,
  postDocId,
  participantId,
  credential,
}) => {
  const id = boardPostOwnerCredentialRecordId({ aliasId, boardId, postDocId });
  const expiresAt = Date.now() + BOARD_POST_OWNER_CREDENTIAL_TTL_MS;
  await setDoc(COLLECTIONS.boardPostOwnerCredentials, id, {
    aliasId,
    boardId,
    postDocId,
    participantId: normalizeBoardParticipantIdForCredential(participantId),
    credentialHash: hashValue(credential),
    expiresAt,
    createdAt: nowIso(),
  });
  return { expiresAt };
};

export const verifyBoardPostOwnerCredential = async ({
  aliasId,
  boardId,
  postDocId,
  participantId,
  credential,
  now = Date.now(),
}) => {
  if (
    typeof credential !== "string" ||
    credential.length < 40 ||
    credential.length > 120
  ) {
    return false;
  }
  const id = boardPostOwnerCredentialRecordId({ aliasId, boardId, postDocId });
  const record = await getDoc(COLLECTIONS.boardPostOwnerCredentials, id);
  if (
    !record ||
    record.aliasId !== aliasId ||
    record.boardId !== boardId ||
    record.postDocId !== postDocId ||
    record.participantId !== normalizeBoardParticipantIdForCredential(participantId) ||
    !Number.isFinite(record.expiresAt) ||
    record.expiresAt <= now ||
    typeof record.credentialHash !== "string"
  ) {
    return false;
  }
  const expected = Buffer.from(record.credentialHash, "hex");
  const supplied = Buffer.from(hashValue(credential), "hex");
  return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
};

export const deleteBoardPostOwnerCredential = async ({
  aliasId,
  boardId,
  postDocId,
}) => {
  await deleteDoc(
    COLLECTIONS.boardPostOwnerCredentials,
    boardPostOwnerCredentialRecordId({ aliasId, boardId, postDocId }),
  );
};

export const queryDocs = async (
  collectionName,
  filters = [],
  {
    limit = 100,
    orderById = false,
    startAfterId = "",
    includeDocumentId = false,
  } = {},
) => {
  authReadObserverForServerTests?.({
    type: "queryDocs",
    collectionName,
    filters,
  });
  const db = requireFirestore();
  if (db) {
    let query = db.collection(collectionName);
    for (const filter of filters) {
      query = query.where(filter.field, filter.op || "==", filter.value);
    }
    if (orderById) {
      query = query.orderBy(FieldPath.documentId());
      if (startAfterId) query = query.startAfter(startAfterId);
    }
    if (limit) {
      query = query.limit(limit);
    }
    const snapshot = await query.get();
    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
      ...(includeDocumentId ? { documentId: doc.id } : {}),
    }));
  }

  const store = Array.from(collectionMap[collectionName].entries()).map(
    ([id, value]) => ({ id, ...value, ...(includeDocumentId ? { documentId: id } : {}) }),
  );
  return store
    .filter((item) =>
      filters.every((filter) => {
        const operator = filter.op || "==";
        if (operator === "==") return item[filter.field] === filter.value;
        if (operator === "in") {
          return (
            Array.isArray(filter.value) &&
            filter.value.includes(item[filter.field])
          );
        }
        if (operator === ">") {
          return item[filter.field] > filter.value;
        }
        return false;
      }),
    )
    .filter((item) =>
      !startAfterId || !orderById ||
      Buffer.compare(Buffer.from(item.id, "utf8"), Buffer.from(startAfterId, "utf8")) > 0,
    )
    .sort((left, right) => orderById
      ? Buffer.compare(Buffer.from(left.id, "utf8"), Buffer.from(right.id, "utf8"))
      : 0)
    .slice(0, limit || undefined);
};

const encryptPendingInviteToken = (token) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    inviteTokenEncryptionKey,
    iv,
  );
  const encrypted = Buffer.concat([
    cipher.update(String(token), "utf8"),
    cipher.final(),
  ]);
  return `v1.${iv.toString("base64url")}.${cipher
    .getAuthTag()
    .toString("base64url")}.${encrypted.toString("base64url")}`;
};

const decryptPendingInviteToken = (value) => {
  const [version, iv, tag, encrypted] = String(value || "").split(".");
  if (version !== "v1" || !iv || !tag || !encrypted) return null;
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      inviteTokenEncryptionKey,
      Buffer.from(iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
};

const findOutstandingInvite = (invites, churchId, email) =>
  invites.find(
    (invite) =>
      invite.churchId === churchId &&
      invite.email === email &&
      (invite.status === "pending" || invite.status === "expired") &&
      !invite.acceptedAt,
  ) || null;

const findOutstandingInviteByEmail = async (churchId, email) => {
  const db = requireFirestore();
  if (db) {
    const snapshot = await db
      .collection(COLLECTIONS.invites)
      .where("churchId", "==", churchId)
      .get();
    return findOutstandingInvite(
      snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      churchId,
      email,
    );
  }

  return findOutstandingInvite(
    Array.from(collectionMap[COLLECTIONS.invites].values()),
    churchId,
    email,
  );
};

const createInviteIfAvailable = async (invite) => {
  const db = requireFirestore();
  if (db) {
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(
        db
          .collection(COLLECTIONS.invites)
          .where("churchId", "==", invite.churchId),
      );
      const existingInvite = findOutstandingInvite(
        snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
        invite.churchId,
        invite.email,
      );
      if (existingInvite) return existingInvite;
      transaction.create(
        db.collection(COLLECTIONS.invites).doc(invite.inviteId),
        invite,
      );
      return null;
    });
  }

  const existingInvite = findOutstandingInvite(
    Array.from(collectionMap[COLLECTIONS.invites].values()),
    invite.churchId,
    invite.email,
  );
  if (existingInvite) {
    return existingInvite;
  }
  collectionMap[COLLECTIONS.invites].set(invite.inviteId, invite);
  return null;
};

const deleteUnsentInvite = async ({ churchId, inviteId, tokenHash }) => {
  const db = requireFirestore();
  if (db) {
    await db.runTransaction(async (transaction) => {
      const inviteRef = db.collection(COLLECTIONS.invites).doc(inviteId);
      const snapshot = await transaction.get(inviteRef);
      if (!snapshot.exists) return;
      const current = snapshot.data();
      if (
        current.churchId === churchId &&
        current.status === "pending" &&
        current.tokenHash === tokenHash
      ) {
        transaction.delete(inviteRef);
      }
    });
    return;
  }

  const current = collectionMap[COLLECTIONS.invites].get(inviteId);
  if (
    current?.churchId === churchId &&
    current.status === "pending" &&
    current.tokenHash === tokenHash
  ) {
    collectionMap[COLLECTIONS.invites].delete(inviteId);
  }
};

const updateInviteForResend = async ({
  churchId,
  inviteId,
  patch,
  expectedTokenHash,
}) => {
  const db = requireFirestore();
  if (db) {
    return db.runTransaction(async (transaction) => {
      const inviteRef = db.collection(COLLECTIONS.invites).doc(inviteId);
      const snapshot = await transaction.get(inviteRef);
      if (!snapshot.exists) throw httpError(404, "Invite not found.");
      const current = { id: snapshot.id, ...snapshot.data() };
      if (current.churchId !== churchId) {
        throw httpError(404, "Invite not found.");
      }
      if (expectedTokenHash && current.tokenHash !== expectedTokenHash) {
        throw httpError(
          409,
          "This invite changed while the resend was starting.",
        );
      }
      if (current.status === "accepted" || current.acceptedAt) {
        throw httpError(400, "Accepted invites cannot be resent.");
      }
      if (current.status === "revoked") {
        throw httpError(400, "Revoked invites cannot be resent.");
      }
      if (current.status !== "pending" && !isInviteExpired(current)) {
        throw httpError(400, "Only active or expired invites can be resent.");
      }
      transaction.update(inviteRef, patch);
      return { ...current, ...patch };
    });
  }

  const current = collectionMap[COLLECTIONS.invites].get(inviteId);
  if (!current || current.churchId !== churchId) {
    throw httpError(404, "Invite not found.");
  }
  if (expectedTokenHash && current.tokenHash !== expectedTokenHash) {
    throw httpError(409, "This invite changed while the resend was starting.");
  }
  if (current.status === "accepted" || current.acceptedAt) {
    throw httpError(400, "Accepted invites cannot be resent.");
  }
  if (current.status === "revoked") {
    throw httpError(400, "Revoked invites cannot be resent.");
  }
  if (current.status !== "pending" && !isInviteExpired(current)) {
    throw httpError(400, "Only active or expired invites can be resent.");
  }
  const updated = { ...current, ...patch };
  collectionMap[COLLECTIONS.invites].set(inviteId, updated);
  return { id: inviteId, ...updated };
};

const clearPendingInviteToken = async ({ churchId, inviteId, tokenHash }) => {
  const db = requireFirestore();
  if (db) {
    await db.runTransaction(async (transaction) => {
      const inviteRef = db.collection(COLLECTIONS.invites).doc(inviteId);
      const snapshot = await transaction.get(inviteRef);
      if (!snapshot.exists) return;
      const current = snapshot.data();
      if (current.churchId === churchId && current.tokenHash === tokenHash) {
        transaction.update(inviteRef, { pendingResendToken: null });
      }
    });
    return;
  }

  const current = collectionMap[COLLECTIONS.invites].get(inviteId);
  if (current?.churchId === churchId && current.tokenHash === tokenHash) {
    collectionMap[COLLECTIONS.invites].set(inviteId, {
      ...current,
      pendingResendToken: null,
    });
  }
};

const createSecurityEventRecord = (event) => {
  const eventId = createId("event");
  return {
    eventId,
    createdAt: nowIso(),
    ...event,
  };
};

const addSecurityEvent = async (event) => {
  const payload = createSecurityEventRecord(event);
  await setDoc(COLLECTIONS.securityEvents, payload.eventId, payload);
  logAuthEvent("log", event.type || "security_event", payload);
  return payload;
};

/**
 * Store one consent record per church and normalized phone number. Legacy
 * phone-global documents remain readable only for audit/migration tooling; no
 * eligibility lookup falls back to them.
 */
const upsertSmsConsent = async (
  churchId,
  phoneNumber,
  {
    challengeId,
    cancellationToken,
    source = "web_form",
    consentProvenance = {},
    preserveExistingActive = false,
  } = {},
) => {
  const normalizedPhoneNumber = normalizeUsPhoneNumber(phoneNumber);
  const consentId = smsConsentIdForChurchPhone(churchId, normalizedPhoneNumber);
  if (!consentId) throw httpError(400, "A church is required for SMS consent.");
  const submittedAt = nowIso();
  const challenge = createSmsConsentChallenge({
    churchId,
    phoneNumber: normalizedPhoneNumber,
    challengeId,
    cancellationToken,
  });
  const challengeFields = {
    verificationCodeHash: challenge.codeHash,
    verificationCodeSalt: challenge.codeSalt,
    verificationExpiresAt: challenge.expiresAt,
    verificationChallengeId: challenge.challengeId,
    verificationCancellationTokenHash: challenge.cancellationTokenHash,
    verificationCancellationExpiresAt: challenge.expiresAt,
    lastCancelledVerificationChallengeId: null,
    lastCancelledVerificationTokenHash: null,
    lastCancelledVerificationTokenExpiresAt: null,
    verificationAttempts: 0,
    verificationDeliveryStatus: "sending",
    updatedAt: submittedAt,
  };
  const expiredPendingReplacementFields = (existing) => {
    const newConsentSubmission =
      existing.source !== source ||
      existing.inviteId !== consentProvenance.inviteId ||
      existing.userId !== consentProvenance.userId;
    return {
      ...(newConsentSubmission
        ? { previousConsentSubmission: {
            source: existing.source || null,
            inviteId: existing.inviteId || null,
            consentSubmittedAt: existing.consentSubmittedAt || null,
            consentText: existing.consentText || null,
            consentVersion: existing.consentVersion || null,
          } }
        : {}),
      source,
      ...consentProvenance,
      consentVersion: newConsentSubmission ? SMS_CONSENT_VERSION : existing.consentVersion || SMS_CONSENT_VERSION,
      consentText: newConsentSubmission ? SMS_CONSENT_TEXT : existing.consentText || SMS_CONSENT_TEXT,
      consentSubmittedAt: newConsentSubmission ? submittedAt : existing.consentSubmittedAt || submittedAt,
      ...challengeFields,
    };
  };
  const db = requireFirestore();

  if (db) {
    const transactionResult = await db.runTransaction(async (transaction) => {
      const consentRef = db.collection(COLLECTIONS.smsConsents).doc(consentId);
      const snapshot = await transaction.get(consentRef);
      const existing = snapshot.exists ? snapshot.data() : null;
      if (existing?.status === "opted_out" || existing?.optedOutAt || existing?.optedOut === true) {
        throw httpError(400, "This phone number has opted out of SMS.");
      }
      if (existing?.status === "opted_in") {
        if (preserveExistingActive) return { alreadyOptedIn: true };
        // Anonymous resubmission may rotate the challenge, but not the verified snapshot.
        transaction.set(consentRef, challengeFields, { merge: true });
        return { shouldSend: true };
      }
      if (existing?.status === "pending") {
        const matchingInviteRetry =
          preserveExistingActive &&
          existing.source === source &&
          existing.inviteId === consentProvenance.inviteId &&
          existing.verificationChallengeId === challenge.challengeId &&
          existing.verificationDeliveryStatus !== "failed" &&
          matchesSmsConsentCancellationCapability({
            churchId,
            phoneNumber: normalizedPhoneNumber,
            challengeId: challenge.challengeId,
            cancellationToken: challenge.cancellationToken,
            storedHash: existing.verificationCancellationTokenHash,
            expiresAt: existing.verificationCancellationExpiresAt,
          });
        if (matchingInviteRetry) return { shouldSend: false, retry: true };
        if (preserveExistingActive) {
          const challengeExpired =
            !existing.verificationCodeHash ||
            new Date(existing.verificationExpiresAt || "").getTime() <= Date.now();
          const deliveryFailed = existing.verificationDeliveryStatus === "failed";
          if (challengeExpired || deliveryFailed) {
            transaction.set(consentRef, expiredPendingReplacementFields(existing), { merge: true });
            return { shouldSend: true, renewed: true };
          }
          throw httpError(409, "SMS verification is already in progress for this number.");
        }
      }
      transaction.set(consentRef, {
        consentId,
        churchId,
        phoneNumber: normalizedPhoneNumber,
        phoneHash: hashValue(normalizedPhoneNumber),
        status: "pending",
        source,
        ...consentProvenance,
        consentVersion: SMS_CONSENT_VERSION,
        consentText: SMS_CONSENT_TEXT,
        consentSubmittedAt: submittedAt,
        ...(existing?.consentedAt ? { consentedAt: existing.consentedAt } : {}),
        ...(existing?.verifiedAt ? { verifiedAt: existing.verifiedAt } : {}),
        optedOutAt: existing?.optedOutAt || null,
        createdAt: existing?.createdAt || submittedAt,
        ...challengeFields,
      });
      return { shouldSend: true };
    });
    return {
      consentId,
      challenge,
      shouldSend: transactionResult?.shouldSend === true,
      alreadyOptedIn: transactionResult?.alreadyOptedIn === true,
      retry: transactionResult?.retry === true,
    };
  }

  return withSmsConsentMutationLock(consentId, async () => {
    const existing = await getDoc(COLLECTIONS.smsConsents, consentId);
    if (existing?.status === "opted_out" || existing?.optedOutAt || existing?.optedOut === true) {
      throw httpError(400, "This phone number has opted out of SMS.");
    }
    if (existing?.status === "opted_in") {
      if (preserveExistingActive) {
        return { consentId, challenge: null, shouldSend: false, alreadyOptedIn: true };
      }
      // Keep the in-memory fallback aligned with the transactional path above.
      await setDoc(COLLECTIONS.smsConsents, consentId, challengeFields, {
        merge: true,
      });
      return { consentId, challenge, shouldSend: true };
    }
    if (existing?.status === "pending") {
      const matchingInviteRetry =
        preserveExistingActive &&
        existing.source === source &&
        existing.inviteId === consentProvenance.inviteId &&
        existing.verificationChallengeId === challenge.challengeId &&
        existing.verificationDeliveryStatus !== "failed" &&
        matchesSmsConsentCancellationCapability({
          churchId,
          phoneNumber: normalizedPhoneNumber,
          challengeId: challenge.challengeId,
          cancellationToken: challenge.cancellationToken,
          storedHash: existing.verificationCancellationTokenHash,
          expiresAt: existing.verificationCancellationExpiresAt,
        });
      if (matchingInviteRetry) {
        return { consentId, challenge, shouldSend: false, retry: true };
      }
      if (preserveExistingActive) {
        const challengeExpired =
          !existing.verificationCodeHash ||
          new Date(existing.verificationExpiresAt || "").getTime() <= Date.now();
        const deliveryFailed = existing.verificationDeliveryStatus === "failed";
        if (challengeExpired || deliveryFailed) {
          await setDoc(COLLECTIONS.smsConsents, consentId, expiredPendingReplacementFields(existing), {
            merge: true,
          });
          return { consentId, challenge, shouldSend: true, renewed: true };
        }
        throw httpError(409, "SMS verification is already in progress for this number.");
      }
    }
    await setDoc(
      COLLECTIONS.smsConsents,
      consentId,
      {
        consentId,
        churchId,
        phoneNumber: normalizedPhoneNumber,
        phoneHash: hashValue(normalizedPhoneNumber),
        status: "pending",
        source,
        ...consentProvenance,
        consentVersion: SMS_CONSENT_VERSION,
        consentText: SMS_CONSENT_TEXT,
        consentSubmittedAt: submittedAt,
        ...(existing?.consentedAt ? { consentedAt: existing.consentedAt } : {}),
        ...(existing?.verifiedAt ? { verifiedAt: existing.verifiedAt } : {}),
        optedOutAt: existing?.optedOutAt || null,
        createdAt: existing?.createdAt || submittedAt,
        ...challengeFields,
      },
      { merge: false },
    );
    return { consentId, challenge, shouldSend: true };
  });
};

const recordAdminSmsConsent = async ({
  churchId,
  memberId,
  phoneNumberSnapshot,
  source,
  consentedAt,
  recordedByUid,
}) => {
  const normalizedPhoneNumber = normalizeUsPhoneNumber(phoneNumberSnapshot);
  const consentId = smsConsentIdForChurchPhone(churchId, normalizedPhoneNumber);
  if (!consentId) throw httpError(400, "A valid mobile number is required.");
  const recordedAt = nowIso();
  const record = {
    consentId,
    churchId,
    phoneNumber: normalizedPhoneNumber,
    phoneHash: hashValue(normalizedPhoneNumber),
    status: "opted_in",
    optedOut: false,
    optedOutAt: null,
    source,
    consentedAt,
    recordedAt,
    recordedByUid,
    consentVersion: SMS_CONSENT_VERSION,
    consentText: SMS_CONSENT_TEXT,
    verificationCodeHash: null,
    verificationCodeSalt: null,
    verificationExpiresAt: null,
    verificationChallengeId: null,
    verificationCancellationTokenHash: null,
    verificationCancellationExpiresAt: null,
    verificationAttempts: 0,
    lastCancelledVerificationChallengeId: null,
    lastCancelledVerificationTokenHash: null,
    lastCancelledVerificationTokenExpiresAt: null,
    createdAt: recordedAt,
    updatedAt: recordedAt,
  };
  const db = requireFirestore();
  const protectExistingConsent = (existing) => {
    if (existing?.status === "opted_out" || existing?.optedOutAt || existing?.optedOut === true) {
      throw httpError(409, "This phone number opted out. The person must text START to opt in again.");
    }
    if (existing?.status === "opted_in") {
      throw httpError(409, "SMS consent is already recorded for this number.");
    }
  };

  if (db) {
    return db.runTransaction(async (transaction) => {
      const memberRef = db.collection(COLLECTIONS.teamRosterMembers).doc(memberId);
      const consentRef = db.collection(COLLECTIONS.smsConsents).doc(consentId);
      const [memberSnapshot, consentSnapshot] = await Promise.all([
        transaction.get(memberRef),
        transaction.get(consentRef),
      ]);
      const member = memberSnapshot.exists ? memberSnapshot.data() : null;
      if (!member || member.churchId !== churchId) throw httpError(404, "Roster member not found.");
      if (member.archivedAt) throw httpError(409, "Archived roster members cannot be opted in to SMS.");
      if (normalizeUsPhoneNumber(member.phoneNumber) !== normalizedPhoneNumber) {
        throw httpError(409, "This member's mobile number changed. Reload the member and try again.");
      }
      const existing = consentSnapshot.exists ? consentSnapshot.data() : null;
      protectExistingConsent(existing);
      transaction.set(
        consentRef,
        { ...record, createdAt: existing?.createdAt || recordedAt },
        { merge: true },
      );
      return { consentId, record: { ...record, createdAt: existing?.createdAt || recordedAt } };
    });
  }

  return withSmsConsentMutationLock(consentId, async () => {
    const existing = await getDoc(COLLECTIONS.smsConsents, consentId);
    protectExistingConsent(existing);
    const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
    if (!member || member.churchId !== churchId) throw httpError(404, "Roster member not found.");
    if (member.archivedAt) throw httpError(409, "Archived roster members cannot be opted in to SMS.");
    if (normalizeUsPhoneNumber(member.phoneNumber) !== normalizedPhoneNumber) {
      throw httpError(409, "This member's mobile number changed. Reload the member and try again.");
    }
    const nextRecord = { ...record, createdAt: existing?.createdAt || recordedAt };
    await setDoc(COLLECTIONS.smsConsents, consentId, nextRecord, { merge: true });
    return { consentId, record: nextRecord };
  });
};

const markSmsConsentChallengeSent = async ({ consentId, challengeId, provider, method }) => {
  const sentAt = nowIso();
  const db = requireFirestore();
  const patch = {
      verificationSentAt: sentAt,
      verificationProvider: provider || "sms",
      verificationMethod: method || "sms_otp",
      verificationDeliveryStatus: "sent",
      updatedAt: sentAt,
    };
  if (db) {
    return db.runTransaction(async (transaction) => {
      const ref = db.collection(COLLECTIONS.smsConsents).doc(consentId);
      const snapshot = await transaction.get(ref);
      const record = snapshot.exists ? snapshot.data() : null;
      if (record?.status !== "pending" || record.verificationChallengeId !== challengeId) return false;
      transaction.set(ref, patch, { merge: true });
      return true;
    });
  }
  return withSmsConsentMutationLock(consentId, async () => {
    const record = await getDoc(COLLECTIONS.smsConsents, consentId);
    if (record?.status !== "pending" || record.verificationChallengeId !== challengeId) return false;
    await setDoc(COLLECTIONS.smsConsents, consentId, patch, { merge: true });
    return true;
  });
};

const markInviteSmsChallengeDelivery = async ({ consentId, challengeId, status }) => {
  const updatedAt = nowIso();
  const patch = {
    verificationDeliveryStatus: status,
    ...(status === "failed" ? {
      verificationCodeHash: null,
      verificationCodeSalt: null,
      verificationExpiresAt: null,
    } : {}),
    updatedAt,
  };
  const db = requireFirestore();
  if (db) {
    return db.runTransaction(async (transaction) => {
      const ref = db.collection(COLLECTIONS.smsConsents).doc(consentId);
      const snapshot = await transaction.get(ref);
      const record = snapshot.exists ? snapshot.data() : null;
      if (record?.status !== "pending" || record.verificationChallengeId !== challengeId) return false;
      transaction.set(ref, patch, { merge: true });
      return true;
    });
  }
  return withSmsConsentMutationLock(consentId, async () => {
    const record = await getDoc(COLLECTIONS.smsConsents, consentId);
    if (record?.status !== "pending" || record.verificationChallengeId !== challengeId) return false;
    await setDoc(COLLECTIONS.smsConsents, consentId, patch, { merge: true });
    return true;
  });
};

const verifySmsConsent = async (churchId, phoneNumber, code, challengeId) => {
  const normalizedPhoneNumber = normalizeUsPhoneNumber(phoneNumber);
  const consentId = smsConsentIdForChurchPhone(churchId, normalizedPhoneNumber);
  if (!consentId) throw httpError(400, "A church is required for SMS consent.");
  const db = requireFirestore();
  const throwVerificationFailure = (reason) => {
    if (reason === "expired") {
      throw httpError(409, "That verification code expired. Request a new code or continue without SMS.", "sms_challenge_expired");
    }
    if (reason === "locked" || reason === "max_attempts") {
      throw httpError(409, "This verification code can no longer be used. Request a new code or continue without SMS.", "sms_challenge_unavailable");
    }
    if (reason === "unavailable") {
      throw httpError(409, "This verification code is no longer available. Request a new code or continue without SMS.", "sms_challenge_unavailable");
    }
    throw httpError(400, "That verification code is not valid.", "sms_code_invalid");
  };

  if (db) {
    const transactionResult = await db.runTransaction(async (transaction) => {
      const consentRef = db.collection(COLLECTIONS.smsConsents).doc(consentId);
      const snapshot = await transaction.get(consentRef);
      const record = snapshot.exists ? snapshot.data() : null;
      // challengeId binds current clients to the exact challenge. Keep it
      // optional for already-open clients from before this field was added.
      const challengeMatches =
        !challengeId || record?.verificationChallengeId === challengeId;
      const result = challengeMatches
        ? verifySmsConsentCode({ record, code })
        : { ok: false, reason: "unavailable" };
      if (!result.ok) {
        const attempts = Number(record?.verificationAttempts || 0) + 1;
        if (challengeMatches && record?.verificationCodeHash) {
          transaction.set(
            consentRef,
            {
              verificationAttempts: attempts,
              ...(attempts >= SMS_CONSENT_MAX_ATTEMPTS
                ? { verificationCodeHash: null }
                : {}),
              updatedAt: nowIso(),
            },
            { merge: true },
          );
        }
        return {
          status: attempts >= SMS_CONSENT_MAX_ATTEMPTS ? "max_attempts" : result.reason,
        };
      }
      const verifiedAt = nowIso();
      transaction.set(
        consentRef,
        {
          status: "opted_in",
          ...(record?.status === "opted_in"
            ? { verificationConfirmedAt: verifiedAt }
            : { consentedAt: verifiedAt, verifiedAt }),
          verificationCodeHash: null,
          verificationCodeSalt: null,
          verificationExpiresAt: null,
          verificationChallengeId: null,
          verificationCancellationTokenHash: null,
          verificationCancellationExpiresAt: null,
          updatedAt: verifiedAt,
        },
        { merge: true },
      );
      return { status: "verified", verifiedAt };
    });

    if (transactionResult.status !== "verified") throwVerificationFailure(transactionResult.status);
    const { verifiedAt } = transactionResult;
    return { consentId, verifiedAt };
  }

  return withSmsConsentMutationLock(consentId, async () => {
    const record = await getDoc(COLLECTIONS.smsConsents, consentId);
    const challengeMatches =
      !challengeId || record?.verificationChallengeId === challengeId;
    const result = challengeMatches
      ? verifySmsConsentCode({ record, code })
      : { ok: false, reason: "unavailable" };
    if (!result.ok) {
      if (challengeMatches && record?.verificationCodeHash) {
        const attempts = Number(record.verificationAttempts || 0) + 1;
        await setDoc(
          COLLECTIONS.smsConsents,
          consentId,
          {
            verificationAttempts: attempts,
            ...(attempts >= SMS_CONSENT_MAX_ATTEMPTS
              ? { verificationCodeHash: null }
              : {}),
            updatedAt: nowIso(),
          },
          { merge: true },
        );
      }
      throwVerificationFailure(result.reason);
    }
    const verifiedAt = nowIso();
    await setDoc(
      COLLECTIONS.smsConsents,
      consentId,
      {
        status: "opted_in",
        ...(record?.status === "opted_in"
          ? { verificationConfirmedAt: verifiedAt }
          : { consentedAt: verifiedAt, verifiedAt }),
        verificationCodeHash: null,
        verificationCodeSalt: null,
        verificationExpiresAt: null,
        verificationChallengeId: null,
        verificationCancellationTokenHash: null,
        verificationCancellationExpiresAt: null,
        updatedAt: verifiedAt,
      },
      { merge: true },
    );
    return { consentId, verifiedAt };
  });
};

const cancelSmsConsentVerification = async ({
  churchId,
  phoneNumber,
  challengeId,
  cancellationToken,
}) => {
  const normalizedPhoneNumber = normalizeUsPhoneNumber(phoneNumber);
  const consentId = smsConsentIdForChurchPhone(churchId, normalizedPhoneNumber);
  if (!consentId) return { confirmed: false };
  const db = requireFirestore();
  const now = Date.now();
  const nowTimestamp = new Date(now).toISOString();
  const isMatchingCapability = (record, idField, hashField, expiresField) =>
    record?.[idField] === challengeId &&
    matchesSmsConsentCancellationCapability({
      churchId,
      phoneNumber: normalizedPhoneNumber,
      challengeId,
      cancellationToken,
      storedHash: record?.[hashField],
      expiresAt: record?.[expiresField],
      now,
    });
  const cancelledChallengeFields = {
    verificationCodeHash: null,
    verificationCodeSalt: null,
    verificationExpiresAt: null,
    verificationChallengeId: null,
    verificationCancellationTokenHash: null,
    verificationCancellationExpiresAt: null,
    lastCancelledVerificationChallengeId: challengeId,
  };

  if (db) {
    return db.runTransaction(async (transaction) => {
      const consentRef = db.collection(COLLECTIONS.smsConsents).doc(consentId);
      const snapshot = await transaction.get(consentRef);
      const record = snapshot.exists ? snapshot.data() : null;
      if (record?.status === "opted_out" || record?.optedOutAt) {
        return { confirmed: false };
      }
      if (
        isMatchingCapability(
          record,
          "lastCancelledVerificationChallengeId",
          "lastCancelledVerificationTokenHash",
          "lastCancelledVerificationTokenExpiresAt",
        )
      ) {
        return { confirmed: true, alreadyCancelled: true, consentId };
      }
      if (
        !isMatchingCapability(
          record,
          "verificationChallengeId",
          "verificationCancellationTokenHash",
          "verificationCancellationExpiresAt",
        )
      ) {
        return { confirmed: false };
      }
      transaction.set(
        consentRef,
        {
          ...cancelledChallengeFields,
          lastCancelledVerificationTokenHash:
            record.verificationCancellationTokenHash,
          lastCancelledVerificationTokenExpiresAt:
            record.verificationCancellationExpiresAt,
          verificationCancelledAt: nowTimestamp,
          updatedAt: nowTimestamp,
        },
        { merge: true },
      );
      return { confirmed: true, alreadyCancelled: false, consentId };
    });
  }

  return withSmsConsentMutationLock(consentId, async () => {
    const record = await getDoc(COLLECTIONS.smsConsents, consentId);
    if (record?.status === "opted_out" || record?.optedOutAt) {
      return { confirmed: false };
    }
    if (
      isMatchingCapability(
        record,
        "lastCancelledVerificationChallengeId",
        "lastCancelledVerificationTokenHash",
        "lastCancelledVerificationTokenExpiresAt",
      )
    ) {
      return { confirmed: true, alreadyCancelled: true, consentId };
    }
    if (
      !isMatchingCapability(
        record,
        "verificationChallengeId",
        "verificationCancellationTokenHash",
        "verificationCancellationExpiresAt",
      )
    ) {
      return { confirmed: false };
    }
    await setDoc(
      COLLECTIONS.smsConsents,
      consentId,
      {
        ...cancelledChallengeFields,
        lastCancelledVerificationTokenHash:
          record.verificationCancellationTokenHash,
        lastCancelledVerificationTokenExpiresAt:
          record.verificationCancellationExpiresAt,
        verificationCancelledAt: nowTimestamp,
        updatedAt: nowTimestamp,
      },
      { merge: true },
    );
    return { confirmed: true, alreadyCancelled: false, consentId };
  });
};

const buildDesktopAuthBrowserUrl = ({ desktopAuthId, provider }) =>
  `${APP_BASE_URL}/#/login?desktopAuthId=${encodeURIComponent(
    desktopAuthId,
  )}&provider=${encodeURIComponent(provider)}`;

const isDesktopAuthRequestExpired = (request) => {
  const expiresAt = request?.expiresAt
    ? new Date(request.expiresAt).getTime()
    : 0;
  return expiresAt > 0 && expiresAt <= Date.now();
};

const expireDesktopAuthRequestIfNeeded = async (request) => {
  if (!request || request.status === DESKTOP_AUTH_STATUS_COMPLETED) {
    return request;
  }
  if (!isDesktopAuthRequestExpired(request)) {
    return request;
  }
  if (request.status !== DESKTOP_AUTH_STATUS_EXPIRED) {
    await setDoc(
      COLLECTIONS.desktopAuthRequests,
      request.id,
      {
        status: DESKTOP_AUTH_STATUS_EXPIRED,
        expiredAt: nowIso(),
        exchangeCodeHash: null,
        exchangeCodeExpiresAt: null,
        exchangeCodePlaintext: null,
        ttlExpireAt: desktopAuthTtlExpireAtAfterTerminal(),
      },
      { merge: true },
    );
  }
  return {
    ...request,
    status: DESKTOP_AUTH_STATUS_EXPIRED,
    expiredAt: request.expiredAt || nowIso(),
    exchangeCodeHash: null,
    exchangeCodeExpiresAt: null,
    exchangeCodePlaintext: null,
  };
};

/** Serialize exchange-code minting per request to avoid duplicate codes under concurrent polls. */
const desktopAuthExchangeIssueChains = new Map();
const runSerializedDesktopAuthExchangeIssue = async (desktopAuthId, fn) => {
  const previous =
    desktopAuthExchangeIssueChains.get(desktopAuthId) || Promise.resolve();
  const next = previous.catch(() => undefined).then(() => fn());
  desktopAuthExchangeIssueChains.set(desktopAuthId, next);
  try {
    return await next;
  } finally {
    if (desktopAuthExchangeIssueChains.get(desktopAuthId) === next) {
      desktopAuthExchangeIssueChains.delete(desktopAuthId);
    }
  }
};

/**
 * Issues or returns the existing short-lived exchange code for a desktop request
 * in `awaiting_exchange`. Plaintext is stored only until exchange completes or TTL passes
 * so Electron can poll reliably without rotating the code each poll.
 */
const issueDesktopAuthExchangeCode = async (desktopAuthId) =>
  runSerializedDesktopAuthExchangeIssue(desktopAuthId, async () => {
    const request = await expireDesktopAuthRequestIfNeeded(
      await getDoc(COLLECTIONS.desktopAuthRequests, desktopAuthId),
    );
    if (!request || request.status !== DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE) {
      throw httpError(
        409,
        "This desktop sign-in request is not ready for confirmation.",
      );
    }
    const exchangeExpiresAtMs = request.exchangeCodeExpiresAt
      ? new Date(request.exchangeCodeExpiresAt).getTime()
      : 0;
    if (
      request.exchangeCodeHash &&
      request.exchangeCodePlaintext &&
      exchangeExpiresAtMs > Date.now()
    ) {
      return {
        exchangeCode: request.exchangeCodePlaintext,
        exchangeCodeExpiresAt: request.exchangeCodeExpiresAt,
      };
    }
    const exchangeCode = randomSecret(18);
    const exchangeCodeExpiresAt = new Date(
      Date.now() + DESKTOP_AUTH_EXCHANGE_TTL_MS,
    ).toISOString();
    await setDoc(
      COLLECTIONS.desktopAuthRequests,
      desktopAuthId,
      {
        exchangeCodeHash: hashValue(exchangeCode),
        exchangeCodePlaintext: exchangeCode,
        exchangeCodeExpiresAt,
        completedBrowserAt: nowIso(),
        ttlExpireAt: desktopAuthTtlExpireAtActive(request.expiresAt),
      },
      { merge: true },
    );
    return { exchangeCode, exchangeCodeExpiresAt };
  });

const readDesktopAuthRequestForSecret = async ({
  desktopAuthId,
  desktopAuthSecret,
}) => {
  const request = await expireDesktopAuthRequestIfNeeded(
    await getDoc(COLLECTIONS.desktopAuthRequests, desktopAuthId),
  );
  if (!request) {
    throw httpError(
      404,
      "This desktop sign-in request was not found. Start again in WorshipSync.",
    );
  }
  if (request.secretHash !== hashValue(desktopAuthSecret)) {
    throw httpError(403, "This desktop sign-in request is not valid.");
  }
  return request;
};

/** Firestore TTL: policy on `devicePairingRequests.ttlExpireAt` (Timestamp) — configure in Firebase console. */
const devicePairingTtlExpireAt = (expiresAtIso) =>
  Timestamp.fromDate(
    new Date(
      new Date(expiresAtIso).getTime() + DESKTOP_AUTH_IN_FLIGHT_TTL_BUFFER_MS,
    ),
  );

const isDevicePairingRequestExpired = (request) =>
  Boolean(request?.expiresAt) &&
  new Date(request.expiresAt).getTime() <= Date.now();

const expireDevicePairingRequestIfNeeded = async (request) => {
  if (!request || !isDevicePairingRequestExpired(request)) return request;
  if (request.status !== DEVICE_PAIRING_STATUS_EXPIRED) {
    await setDoc(
      COLLECTIONS.devicePairingRequests,
      request.id,
      {
        status: DEVICE_PAIRING_STATUS_EXPIRED,
        expiredAt: nowIso(),
        pairingTokenPlaintext: null,
        ttlExpireAt: Timestamp.fromDate(
          new Date(Date.now() + DESKTOP_AUTH_DOC_PURGE_AFTER_MS),
        ),
      },
      { merge: true },
    );
  }
  return {
    ...request,
    status: DEVICE_PAIRING_STATUS_EXPIRED,
    pairingTokenPlaintext: null,
  };
};

const validateDevicePairingRequestForExchange = (request, requestSecret) => {
  if (!request)
    throw httpError(
      404,
      "This device pairing request was not found. Generate a new QR code.",
    );
  if (request.secretHash !== hashValue(requestSecret))
    throw httpError(403, "This device pairing request is not valid.");
  if (request.status !== DEVICE_PAIRING_STATUS_AWAITING_EXCHANGE) {
    throw httpError(
      409,
      "This device pairing request is not ready for exchange.",
    );
  }
  if (!request.pairingId)
    throw httpError(
      409,
      "This device pairing request is missing its pairing record.",
    );
};

const readDevicePairingRequestForSecret = async ({
  requestId,
  requestSecret,
}) => {
  const request = await expireDevicePairingRequestIfNeeded(
    await getDoc(COLLECTIONS.devicePairingRequests, requestId),
  );
  if (!request)
    throw httpError(
      404,
      "This device pairing request was not found. Generate a new QR code.",
    );
  if (request.secretHash !== hashValue(requestSecret))
    throw httpError(403, "This device pairing request is not valid.");
  return request;
};

const buildDevicePairingApprovalUrl = (requestId) =>
  `${APP_BASE_URL}/#/device-pairing/approve/${encodeURIComponent(requestId)}`;

const createWorkstationPairingRecord = ({ churchId, createdByUid, body }) => {
  const label = String(body?.label || "").trim();
  const appAccess = body?.appAccess || "view";
  const platformType = body?.platformType || "electron";
  const serviceWorkspaceAccess = Boolean(body?.serviceWorkspaceAccess);
  if (!label) throw httpError(400, "A workstation label is required.");
  if (!APP_ACCESS_VALUES.has(appAccess))
    throw httpError(400, "That workstation access level is not valid.");
  if (platformType !== "electron" && platformType !== "web")
    throw httpError(400, "That workstation platform is not valid.");
  const rawToken = `${createNumericCode()}-${crypto.randomUUID()}`;
  const pairingId = createId("workstationPairing");
  return {
    rawToken,
    collection: COLLECTIONS.workstationPairings,
    pairing: {
      pairingId,
      churchId,
      label,
      appAccess,
      platformType,
      serviceWorkspaceAccess,
      tokenHash: hashValue(rawToken),
      status: "pending",
      expiresAt: new Date(Date.now() + PAIRING_TTL_MS).toISOString(),
      createdAt: nowIso(),
      createdByUid,
      redeemedAt: null,
      workstationDeviceId: null,
    },
  };
};

const createDisplayPairingRecord = ({ churchId, createdByUid, body }) => {
  const label = String(body?.label || "").trim();
  const surfaceType = body?.surfaceType || "display";
  const rawOutputId = String(body?.outputId || "").trim();
  if (!label) throw httpError(400, "A display label is required.");
  if (rawOutputId && !/^[A-Za-z0-9_-]{1,64}$/.test(rawOutputId))
    throw httpError(400, "That display output is not valid.");
  const rawToken = `${createNumericCode()}-${crypto.randomUUID()}`;
  const pairingId = createId("displayPairing");
  return {
    rawToken,
    collection: COLLECTIONS.displayPairings,
    pairing: {
      pairingId,
      churchId,
      label,
      surfaceType,
      outputId: rawOutputId || null,
      tokenHash: hashValue(rawToken),
      status: "pending",
      expiresAt: new Date(Date.now() + PAIRING_TTL_MS).toISOString(),
      createdAt: nowIso(),
      createdByUid,
      redeemedAt: null,
      displayDeviceId: null,
    },
  };
};

const devicePairingApprovalChains = new Map();
const serializeDevicePairingApproval = async (requestId, fn) => {
  const previous =
    devicePairingApprovalChains.get(requestId) || Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  devicePairingApprovalChains.set(requestId, next);
  try {
    return await next;
  } finally {
    if (devicePairingApprovalChains.get(requestId) === next)
      devicePairingApprovalChains.delete(requestId);
  }
};

const addWebhookDeliveryEvent = async (deliveryId, event) => {
  const eventId = createWebhookDeliveryEventId(deliveryId);
  const payload = {
    eventId,
    createdAt: nowIso(),
    ...event,
  };
  const db = requireFirestore();
  if (db) {
    const inserted = await db.runTransaction(async (transaction) => {
      const docRef = db.collection(COLLECTIONS.securityEvents).doc(eventId);
      const snapshot = await transaction.get(docRef);
      if (snapshot.exists) {
        return false;
      }
      transaction.set(docRef, payload);
      return true;
    });
    if (!inserted) {
      return null;
    }
  } else {
    const store = collectionMap[COLLECTIONS.securityEvents];
    if (store.has(eventId)) {
      return null;
    }
    store.set(eventId, payload);
  }
  logAuthEvent("log", event.type || "security_event", payload);
  return payload;
};

const getUserByUid = async (uid) => {
  const user = await getDoc(COLLECTIONS.users, uid);
  return user ? { uid: user.id || uid, ...user } : null;
};

const normalizeLinkedMethods = (methods) => {
  const unique = new Set();
  for (const method of methods || []) {
    const normalized = String(method || "").trim();
    if (!normalized) continue;
    unique.add(normalized);
  }
  return Array.from(unique.values()).sort();
};

const extractLinkedMethodsFromAuthRecord = (record) => {
  const methods = new Set();
  for (const provider of record?.providerData || []) {
    const providerId = String(provider?.providerId || "").trim();
    if (!providerId) continue;
    methods.add(providerId);
  }
  if (record?.passwordHash) {
    methods.add("password");
  }
  return normalizeLinkedMethods(Array.from(methods.values()));
};

const getUserByEmail = async (email) => {
  const normalizedEmail = normalizeEmail(email);
  const [user] = await queryDocs(
    COLLECTIONS.users,
    [{ field: "normalizedEmail", value: normalizedEmail }],
    { limit: 1 },
  );
  return user ? { uid: user.id, ...user } : null;
};

const upsertUserProfile = async ({
  uid,
  email,
  primaryEmail,
  linkedMethods,
  displayName,
  migrationSource = "firebase-auth",
}) => {
  const normalizedEmail = normalizeEmail(email);
  const normalizedPrimaryEmail = normalizeEmail(primaryEmail || email);
  const existing = await getDoc(COLLECTIONS.users, uid);
  const payload = {
    uid,
    email: normalizedEmail,
    primaryEmail: normalizedPrimaryEmail,
    linkedMethods: normalizeLinkedMethods(
      linkedMethods || existing?.linkedMethods || [],
    ),
    normalizedEmail,
    displayName: displayName || existing?.displayName || normalizedEmail,
    createdAt: existing?.createdAt || nowIso(),
    lastLoginAt: nowIso(),
    migrationSource: existing?.migrationSource || migrationSource,
  };
  await setDoc(COLLECTIONS.users, uid, payload, { merge: true });
  return payload;
};

const membershipIdFor = ({ churchId, userId }) => `${churchId}_${userId}`;

const getChurchById = async (churchId) => {
  const church = await getDoc(COLLECTIONS.churches, churchId);
  return church ? { churchId: church.id || churchId, ...church } : null;
};

const getMembershipForUser = async (userId, churchId) => {
  if (churchId) {
    const membership = await getDoc(
      COLLECTIONS.memberships,
      membershipIdFor({ churchId, userId }),
    );
    return membership ? { membershipId: membership.id, ...membership } : null;
  }
  const [membership] = await queryDocs(
    COLLECTIONS.memberships,
    [
      { field: "userId", value: userId },
      { field: "status", value: "active" },
    ],
    { limit: 1 },
  );
  return membership ? { membershipId: membership.id, ...membership } : null;
};

const listMembershipsForChurch = async (churchId) => {
  const memberships = await queryDocs(
    COLLECTIONS.memberships,
    [{ field: "churchId", value: churchId }],
    { limit: 500 },
  );
  return memberships.map((membership) => ({
    membershipId: membership.id,
    ...membership,
  }));
};

const listTrustedHumanDevicesForUser = async (userId) => {
  const devices = await queryDocs(
    COLLECTIONS.trustedHumanDevices,
    [{ field: "userId", value: userId }],
    { limit: 100 },
  );
  const rankedDevices = devices
    .map((device) => ({ deviceId: device.id, ...device }))
    .sort(
      (a, b) =>
        new Date(b.lastSeenAt || b.createdAt || 0).getTime() -
        new Date(a.lastSeenAt || a.createdAt || 0).getTime(),
    );

  const byFingerprint = new Map();
  for (const device of rankedDevices) {
    const fingerprintKey =
      String(device.deviceFingerprintHash || "").trim() || device.deviceId;
    const existing = byFingerprint.get(fingerprintKey);
    if (!existing) {
      byFingerprint.set(fingerprintKey, device);
      continue;
    }

    const shouldReplace = Boolean(existing.revokedAt) && !device.revokedAt;
    if (shouldReplace) {
      byFingerprint.set(fingerprintKey, device);
    }
  }

  return Array.from(byFingerprint.values());
};

const getActiveTrustedHumanDevice = async ({ userId, deviceId }) => {
  if (!deviceId) return null;
  const device = await getDoc(COLLECTIONS.trustedHumanDevices, deviceId);
  if (!device || device.userId !== userId || device.revokedAt) return null;
  return { ...device, deviceId };
};

const listTrustedHumanDevicesForChurch = async (churchId) => {
  const memberships = await listMembershipsForChurch(churchId);
  const activeMemberships = memberships.filter(
    (membership) => membership.status === "active",
  );

  const devicesByUser = await Promise.all(
    activeMemberships.map(async (membership) => ({
      membership,
      user: await getUserByUid(membership.userId),
      devices: await listTrustedHumanDevicesForUser(membership.userId),
    })),
  );

  return devicesByUser.flatMap(({ membership, user, devices }) =>
    devices.map((device) => ({
      ...device,
      membershipId: membership.membershipId,
      churchId: membership.churchId,
      user: user
        ? {
            uid: user.uid,
            email: user.email,
            primaryEmail: user.primaryEmail || user.email,
            displayName: user.displayName || "",
            linkedMethods: normalizeLinkedMethods(user.linkedMethods || []),
          }
        : null,
    })),
  );
};

// Both routine team digests use explicit account edit scopes, independent of
// broad access or a volunteer roster link. Callers resolve all-teams forms first.
const listTeamLeadNotifyRecipients = async (churchId, teamIds, category) => {
  const activeTeamIds = (await Promise.all(
    [...new Set(teamIds)].map(async (teamId) => {
      const team = await getDoc(COLLECTIONS.teams, teamId);
      return team && team.churchId === churchId && !team.archivedAt ? teamId : null;
    }),
  )).filter(Boolean);
  const memberships = (await listMembershipsForChurch(churchId)).filter(
    (membership) => membership.status === "active",
  );
  let eligibleCount = 0;
  let optedOutCount = 0;
  const candidates = await Promise.all(
    memberships.map(async (membership) => {
      if (!isTeamLeadForForm({
        teamScopes: membership.permissions?.teamScopes,
        formTeamIds: activeTeamIds,
      })) {
        return { isTeamLead: false };
      }
      eligibleCount += 1;
      const preference = normalizeMembershipNotifications(membership.notifications)[category];
      if (!isNotificationEnabled(category, preference)) {
        optedOutCount += 1;
        return { isTeamLead: false };
      }
      const user = await getUserByUid(membership.userId);
      return {
        isTeamLead: true,
        email: user?.primaryEmail || user?.email || "",
        preference,
      };
    }),
  );
  const recipients = selectIntakeNotifyRecipients(candidates, category);
  logAuthEvent("info", "team.digest.recipients_resolved", {
    churchId, category, activeTeamCount: activeTeamIds.length,
    eligibleCount, optedOutCount, recipientCount: recipients.length,
  });
  return recipients;
};

const listIntakeNotifyRecipients = async (churchId, formTeamIds = []) => {
  const teamIds = formTeamIds.length > 0 ? formTeamIds : (await queryDocs(
    COLLECTIONS.teams,
    [{ field: "churchId", value: churchId }],
    { limit: 5000 },
  )).filter((team) => !team.archivedAt).map((team) => team.id || team.teamId);
  return listTeamLeadNotifyRecipients(churchId, teamIds, "intakeSubmissions");
};

const listInviteAcceptedNotifyRecipients = async (churchId, acceptedUserId) => {
  const memberships = await listMembershipsForChurch(churchId);
  const candidates = await Promise.all(
    memberships.map(async (membership) => {
      if (membership.role !== "admin" || membership.status !== "active") {
        return { isActiveAdmin: false };
      }
      const user = await getUserByUid(membership.userId);
      return {
        isActiveAdmin: true,
        isAcceptedUser: membership.userId === acceptedUserId,
        email: user?.primaryEmail || user?.email || "",
      };
    }),
  );
  return selectInviteAcceptedAdminRecipients(candidates);
};

const resolveScopedTeamNamesForInvite = async (invite) => {
  const permissions = normalizeMembershipPermissions(
    invite.permissions,
    invite.role || "member",
  );
  const scopedTeamIds = listEditableTeamScopeIds(permissions);
  if (scopedTeamIds.length === 0) {
    return [];
  }
  const teams = await Promise.all(
    scopedTeamIds.map((teamId) => getDoc(COLLECTIONS.teams, teamId)),
  );
  return scopedTeamIds.map((teamId, index) => {
    const name = String(teams[index]?.name || "").trim();
    return name || teamId;
  });
};

const sendInviteAcceptedAdminNotifications = async ({ invite, user }) => {
  const recipients = await listInviteAcceptedNotifyRecipients(
    invite.churchId,
    user.uid,
  );
  if (recipients.length === 0) {
    return;
  }
  const church = await getChurchById(invite.churchId);
  const churchName = church?.name || "your church";
  const acceptedEmail = user.primaryEmail || user.email || invite.email || "";
  const acceptedDisplayName = user.displayName || "";
  const acceptedLabel = acceptedDisplayName.trim() || acceptedEmail;
  const role = invite.role || "member";
  const permissions = normalizeMembershipPermissions(
    invite.permissions,
    role,
  );
  const scopedTeamNames = await resolveScopedTeamNamesForInvite(invite);
  const accessLines = buildInviteAcceptedAccessLines({
    role,
    controllerAccess: normalizeControllerAccess(
      invite.controllerAccess ?? invite.appAccess,
      "view",
    ),
    appAccess: invite.appAccess || "view",
    permissions,
    scopedTeamNames,
  });
  const { html, text } = await renderInviteAcceptedAdminEmail({
    acceptedDisplayName,
    acceptedEmail,
    churchName,
    role,
    accessLines,
    managePeopleUrl: `${APP_BASE_URL}/#/account/people`,
  });
  await Promise.all(
    recipients.map((to) =>
      sendEmail({
        to,
        subject: `${acceptedLabel} accepted a WorshipSync invite`,
        textBody: text,
        htmlBody: html,
        tags: {
          type: "invite_accepted",
          churchId: invite.churchId,
          inviteId: invite.inviteId,
          role,
        },
      }).catch((error) =>
        logAuthEvent("warn", "invite.accepted.notify.send-error", {
          churchId: invite.churchId,
          inviteId: invite.inviteId,
          errorMessage: error?.message || "send failed",
        }),
      ),
    ),
  );
};

/**
 * Mint and send an account invite for someone already on a team roster.
 *
 * **Takes the member record, never an address.** That is the security property,
 * and it is structural on purpose: the only caller is a public, unauthenticated
 * endpoint reached from an emailed link, so a signature accepting an `email`
 * would turn "let me make an account" into a way to send WorshipSync-branded
 * mail to anywhere the caller likes. Deriving the address here means there is no
 * parameter through which one could arrive — and the address it lands on is the
 * same inbox that received the link being redeemed.
 *
 * Grants no Controller access. Teams and Services are normalized
 * independently, so accepting does not mutate those permissions. Self-service is defensible
 * because of that ceiling — an owner already put this person on the roster with
 * this address, and the invite adds no access they were not already implicitly
 * given.
 *
 * Not deduplicated against outstanding invites: only `tokenHash` is stored, so
 * an existing one cannot be re-sent, and the reader clicking again is asking for
 * mail they did not get. The caller's rate limit is what bounds it.
 *
 * @param {{ churchId: string, member: { memberId: string, email?: string, userId?: string } }} params
 * @returns {Promise<{ inviteId: string, email: string }>}
 */
const sendRosterMemberInvite = async ({ churchId, member }) => {
  const email = normalizeEmail(member?.email);
  if (!email) {
    throw httpError(
      400,
      "We do not have an email address for you. Ask your team lead to add one.",
    );
  }
  const church = await getChurchById(churchId);
  if (!church) {
    throw httpError(404, "Church not found");
  }

  const rawToken = `${createNumericCode()}-${crypto.randomUUID()}`;
  const inviteId = createId("invite");
  const invite = {
    inviteId,
    churchId,
    email,
    role: "member",
    controllerAccess: "none",
    appAccess: "member",
    permissions: normalizeMembershipPermissions(null, "member"),
    memberId: member.memberId,
    status: "pending",
    tokenHash: hashValue(rawToken),
    expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
    createdAt: nowIso(),
    acceptedAt: null,
    // No admin authored this one. Left blank rather than attributed to someone
    // who did not do it.
    createdByUid: "",
  };
  await setDoc(COLLECTIONS.invites, inviteId, invite);
  // Shows on the roster as an outstanding invite, so an owner is not surprised
  // by an account appearing and can see the request happened.
  await setDoc(
    COLLECTIONS.teamRosterMembers,
    member.memberId,
    { invitedAt: nowIso() },
    { merge: true },
  );

  const churchNameTrimmed = church.name ? String(church.name).trim() : "";
  const inviteEmail = await renderInviteEmail(buildInviteUrl(rawToken), {
    churchName: churchNameTrimmed || "your church",
  });
  await sendEmail({
    to: email,
    subject: `${churchNameTrimmed || "Your church"} invites you to join WorshipSync`,
    textBody: inviteEmail.text,
    htmlBody: inviteEmail.html,
    tags: {
      category: "church_invite",
      churchId,
      inviteId,
      role: "member",
    },
  });
  return { inviteId, email };
};

const getTrustedHumanDeviceByFingerprint = async ({
  userId,
  fingerprintHash,
}) => {
  const devices = await queryDocs(
    COLLECTIONS.trustedHumanDevices,
    [
      { field: "userId", value: userId },
      { field: "deviceFingerprintHash", value: fingerprintHash },
    ],
    { limit: 20 },
  );
  const device = devices.find((item) => !item.revokedAt) || null;
  return device ? { deviceId: device.id, ...device } : null;
};

const createTrustedHumanDevice = async ({
  userId,
  fingerprintHash,
  label,
  platformType,
}) => {
  const existing = await getTrustedHumanDeviceByFingerprint({
    userId,
    fingerprintHash,
  });

  if (existing) {
    const updatedDevice = {
      label: label || existing.label || platformType || "Trusted device",
      platformType: platformType || existing.platformType || null,
      lastSeenAt: nowIso(),
    };
    await setDoc(
      COLLECTIONS.trustedHumanDevices,
      existing.deviceId,
      updatedDevice,
      { merge: true },
    );
    return {
      ...existing,
      ...updatedDevice,
      deviceId: existing.deviceId,
    };
  }

  const deviceId = createId("humanDevice");
  const device = {
    userId,
    deviceFingerprintHash: fingerprintHash,
    label: label || platformType || "Trusted device",
    platformType: platformType || null,
    createdAt: nowIso(),
    lastSeenAt: nowIso(),
    authorizationRevision: 1,
    revokedAt: null,
    revokedBy: null,
  };
  await setDoc(COLLECTIONS.trustedHumanDevices, deviceId, device);
  return { deviceId, ...device };
};

const findDocByTokenHash = async (collectionName, token) => {
  const [item] = await queryDocs(
    collectionName,
    [{ field: "tokenHash", value: hashValue(token || "") }],
    { limit: 1 },
  );
  return item ? { id: item.id, ...item } : null;
};

/** Serialize in-memory pairing redeems per token hash (dev / no-Firestore). */
const memoryPairingRedeemTails = new Map();

const enqueueMemoryPairingRedeem = (tokenHash, fn) => {
  const prev = memoryPairingRedeemTails.get(tokenHash) || Promise.resolve();
  const job = prev.then(() => fn());
  const tail = job.catch(() => {});
  memoryPairingRedeemTails.set(tokenHash, tail);
  tail.finally(() => {
    if (memoryPairingRedeemTails.get(tokenHash) === tail) {
      memoryPairingRedeemTails.delete(tokenHash);
    }
  });
  return job;
};

const setNoStoreHeaders = (res) =>
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  });

const redeemWorkstationPairingFirestore = async (
  token,
  platformTypeFromBody,
) => {
  const db = requireFirestore();
  const tokenHash = hashValue(token);
  return db.runTransaction(async (transaction) => {
    const pairingQuery = db
      .collection(COLLECTIONS.workstationPairings)
      .where("tokenHash", "==", tokenHash)
      .limit(1);
    const querySnap = await transaction.get(pairingQuery);
    if (querySnap.empty) {
      throw httpError(400, "That code isn't valid. Generate a new one.");
    }
    const docSnap = querySnap.docs[0];
    const pairingRef = docSnap.ref;
    const pairing = docSnap.data();
    if (pairing.status !== "pending") {
      throw httpError(400, "That code isn't valid. Generate a new one.");
    }
    if (new Date(pairing.expiresAt).getTime() < Date.now()) {
      transaction.update(pairingRef, { status: "expired" });
      throw httpError(400, "That code expired. Generate a new one.");
    }
    const credential = crypto.randomUUID();
    const deviceId = createId("workstation");
    const workstation = {
      churchId: pairing.churchId,
      authUid: buildRealtimeAuthUid({ sessionKind: SESSION_KIND_WORKSTATION, deviceId }),
      label: pairing.label,
      appAccess: pairing.appAccess,
      platformType: platformTypeFromBody || pairing.platformType || "web",
      serviceWorkspaceAccess: Boolean(pairing.serviceWorkspaceAccess),
      status: "active",
      deviceRevision: 1,
      authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
      authorizationUpdatedAt: nowIso(),
      credentialHash: hashValue(credential),
      createdAt: nowIso(),
      lastSeenAt: nowIso(),
      revokedAt: null,
      revokedBy: null,
      lastOperatorName: null,
    };
    const authorizationEvent = deviceAuthorizationOutboxEvent(deviceId, workstation, workstation.authorizationUpdatedAt);
    transaction.set(
      db.collection(COLLECTIONS.workstationDevices).doc(deviceId),
      workstation,
    );
    stageAuthorizationOutboxEvent(transaction, db, authorizationEvent);
    transaction.update(pairingRef, {
      status: "redeemed",
      redeemedAt: nowIso(),
      workstationDeviceId: deviceId,
    });
    return {
      credential,
      deviceId,
      workstation,
      pairingChurchId: pairing.churchId,
      authorizationOutboxEventId: authorizationEvent.eventId,
    };
  });
};

const redeemWorkstationPairingMemory = async (token, platformTypeFromBody) => {
  const pairing = await findDocByTokenHash(
    COLLECTIONS.workstationPairings,
    token,
  );
  if (!pairing || pairing.status !== "pending") {
    throw httpError(400, "That code isn't valid. Generate a new one.");
  }
  if (new Date(pairing.expiresAt).getTime() < Date.now()) {
    await setDoc(
      COLLECTIONS.workstationPairings,
      pairing.pairingId,
      { status: "expired" },
      { merge: true },
    );
    throw httpError(400, "That code expired. Generate a new one.");
  }
  const credential = crypto.randomUUID();
  const deviceId = createId("workstation");
  const workstation = {
    churchId: pairing.churchId,
    authUid: buildRealtimeAuthUid({ sessionKind: SESSION_KIND_WORKSTATION, deviceId }),
    label: pairing.label,
    appAccess: pairing.appAccess,
    platformType: platformTypeFromBody || pairing.platformType || "web",
    serviceWorkspaceAccess: Boolean(pairing.serviceWorkspaceAccess),
    status: "active",
    deviceRevision: 1,
    authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
    authorizationUpdatedAt: nowIso(),
    credentialHash: hashValue(credential),
    createdAt: nowIso(),
    lastSeenAt: nowIso(),
    revokedAt: null,
    revokedBy: null,
    lastOperatorName: null,
  };
  const authorizationEvent = deviceAuthorizationOutboxEvent(deviceId, workstation, workstation.authorizationUpdatedAt);
  await setDoc(COLLECTIONS.workstationDevices, deviceId, workstation);
  await setDoc(COLLECTIONS.authorizationOutbox, authorizationEvent.eventId, authorizationEvent);
  await setDoc(
    COLLECTIONS.workstationPairings,
    pairing.pairingId,
    {
      status: "redeemed",
      redeemedAt: nowIso(),
      workstationDeviceId: deviceId,
    },
    { merge: true },
  );
  return {
    credential,
    deviceId,
    workstation,
    pairingChurchId: pairing.churchId,
    authorizationOutboxEventId: authorizationEvent.eventId,
  };
};

const redeemDisplayPairingFirestore = async (token) => {
  const db = requireFirestore();
  const tokenHash = hashValue(token);
  return db.runTransaction(async (transaction) => {
    const pairingQuery = db
      .collection(COLLECTIONS.displayPairings)
      .where("tokenHash", "==", tokenHash)
      .limit(1);
    const querySnap = await transaction.get(pairingQuery);
    if (querySnap.empty) {
      throw httpError(400, "That code isn't valid. Generate a new one.");
    }
    const docSnap = querySnap.docs[0];
    const pairingRef = docSnap.ref;
    const pairing = docSnap.data();
    if (pairing.status !== "pending") {
      throw httpError(400, "That code isn't valid. Generate a new one.");
    }
    if (new Date(pairing.expiresAt).getTime() < Date.now()) {
      transaction.update(pairingRef, { status: "expired" });
      throw httpError(400, "That code expired. Generate a new one.");
    }
    const credential = crypto.randomUUID();
    const deviceId = createId("display");
    const display = {
      churchId: pairing.churchId,
      authUid: buildRealtimeAuthUid({ sessionKind: SESSION_KIND_DISPLAY, deviceId }),
      label: pairing.label,
      surfaceType: pairing.surfaceType,
      outputId: pairing.outputId ?? null,
      status: "active",
      deviceRevision: 1,
      authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
      authorizationUpdatedAt: nowIso(),
      credentialHash: hashValue(credential),
      createdAt: nowIso(),
      lastSeenAt: nowIso(),
      revokedAt: null,
      revokedBy: null,
    };
    const authorizationEvent = deviceAuthorizationOutboxEvent(deviceId, display, display.authorizationUpdatedAt);
    transaction.set(
      db.collection(COLLECTIONS.displayDevices).doc(deviceId),
      display,
    );
    stageAuthorizationOutboxEvent(transaction, db, authorizationEvent);
    transaction.update(pairingRef, {
      status: "redeemed",
      redeemedAt: nowIso(),
      displayDeviceId: deviceId,
    });
    return {
      credential,
      deviceId,
      display,
      pairingChurchId: pairing.churchId,
      authorizationOutboxEventId: authorizationEvent.eventId,
    };
  });
};

const redeemDisplayPairingMemory = async (token) => {
  const pairing = await findDocByTokenHash(COLLECTIONS.displayPairings, token);
  if (!pairing || pairing.status !== "pending") {
    throw httpError(400, "That code isn't valid. Generate a new one.");
  }
  if (new Date(pairing.expiresAt).getTime() < Date.now()) {
    await setDoc(
      COLLECTIONS.displayPairings,
      pairing.pairingId,
      { status: "expired" },
      { merge: true },
    );
    throw httpError(400, "That code expired. Generate a new one.");
  }
  const credential = crypto.randomUUID();
  const deviceId = createId("display");
  const display = {
    churchId: pairing.churchId,
    authUid: buildRealtimeAuthUid({ sessionKind: SESSION_KIND_DISPLAY, deviceId }),
    label: pairing.label,
    surfaceType: pairing.surfaceType,
    outputId: pairing.outputId ?? null,
    status: "active",
    deviceRevision: 1,
    authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
    authorizationUpdatedAt: nowIso(),
    credentialHash: hashValue(credential),
    createdAt: nowIso(),
    lastSeenAt: nowIso(),
    revokedAt: null,
    revokedBy: null,
  };
  const authorizationEvent = deviceAuthorizationOutboxEvent(deviceId, display, display.authorizationUpdatedAt);
  await setDoc(COLLECTIONS.displayDevices, deviceId, display);
  await setDoc(COLLECTIONS.authorizationOutbox, authorizationEvent.eventId, authorizationEvent);
  await setDoc(
    COLLECTIONS.displayPairings,
    pairing.pairingId,
    {
      status: "redeemed",
      redeemedAt: nowIso(),
      displayDeviceId: deviceId,
    },
    { merge: true },
  );
  return {
    credential,
    deviceId,
    display,
    pairingChurchId: pairing.churchId,
    authorizationOutboxEventId: authorizationEvent.eventId,
  };
};

const redeemDevicePairingRequestMemory = async ({
  requestId,
  requestSecret,
  platformType,
}) => {
  const request = await expireDevicePairingRequestIfNeeded(
    await getDoc(COLLECTIONS.devicePairingRequests, requestId),
  );
  validateDevicePairingRequestForExchange(request, requestSecret);
  const pairingCollection =
    request.kind === "workstation"
      ? COLLECTIONS.workstationPairings
      : COLLECTIONS.displayPairings;
  const pairing = await getDoc(pairingCollection, request.pairingId);
  if (!pairing || pairing.status !== "pending")
    throw httpError(400, "That pairing request is no longer valid.");
  if (new Date(pairing.expiresAt).getTime() < Date.now()) {
    await setDoc(
      pairingCollection,
      request.pairingId,
      { status: "expired" },
      { merge: true },
    );
    throw httpError(400, "That pairing request expired. Generate a new one.");
  }
  const credential = crypto.randomUUID();
  const deviceId = createId(request.kind);
  const device =
    request.kind === "workstation"
      ? {
          churchId: pairing.churchId,
          label: pairing.label,
          appAccess: pairing.appAccess,
          platformType: platformType || pairing.platformType || "web",
          serviceWorkspaceAccess: Boolean(pairing.serviceWorkspaceAccess),
          status: "active",
          credentialHash: hashValue(credential),
          createdAt: nowIso(),
          lastSeenAt: nowIso(),
          revokedAt: null,
          revokedBy: null,
          lastOperatorName: null,
        }
      : {
          churchId: pairing.churchId,
          label: pairing.label,
          surfaceType: pairing.surfaceType,
          outputId: pairing.outputId ?? null,
          status: "active",
          credentialHash: hashValue(credential),
          createdAt: nowIso(),
          lastSeenAt: nowIso(),
          revokedAt: null,
          revokedBy: null,
        };
  const deviceCollection =
    request.kind === "workstation"
      ? COLLECTIONS.workstationDevices
      : COLLECTIONS.displayDevices;
  await setDoc(deviceCollection, deviceId, device);
  await setDoc(
    pairingCollection,
    request.pairingId,
    {
      status: "redeemed",
      redeemedAt: nowIso(),
      ...(request.kind === "workstation"
        ? { workstationDeviceId: deviceId }
        : { displayDeviceId: deviceId }),
    },
    { merge: true },
  );
  await setDoc(
    COLLECTIONS.devicePairingRequests,
    requestId,
    { status: "redeemed", redeemedAt: nowIso(), pairingTokenPlaintext: null },
    { merge: true },
  );
  return {
    credential,
    deviceId,
    device,
    pairingChurchId: pairing.churchId,
    kind: request.kind,
  };
};

const redeemDevicePairingRequestFirestore = async ({
  requestId,
  requestSecret,
  platformType,
}) => {
  const db = requireFirestore();
  return db.runTransaction(async (transaction) => {
    const requestRef = db
      .collection(COLLECTIONS.devicePairingRequests)
      .doc(requestId);
    const requestSnap = await transaction.get(requestRef);
    const request = requestSnap.exists
      ? { id: requestSnap.id, ...requestSnap.data() }
      : null;
    validateDevicePairingRequestForExchange(request, requestSecret);
    const pairingCollection =
      request.kind === "workstation"
        ? COLLECTIONS.workstationPairings
        : COLLECTIONS.displayPairings;
    const pairingRef = db.collection(pairingCollection).doc(request.pairingId);
    const pairingSnap = await transaction.get(pairingRef);
    const pairing = pairingSnap.exists ? pairingSnap.data() : null;
    if (!pairing || pairing.status !== "pending")
      throw httpError(400, "That pairing request is no longer valid.");
    if (new Date(pairing.expiresAt).getTime() < Date.now()) {
      transaction.update(pairingRef, { status: "expired" });
      throw httpError(400, "That pairing request expired. Generate a new one.");
    }
    const credential = crypto.randomUUID();
    const deviceId = createId(request.kind);
    const device =
      request.kind === "workstation"
        ? {
            churchId: pairing.churchId,
            label: pairing.label,
            appAccess: pairing.appAccess,
            platformType: platformType || pairing.platformType || "web",
            serviceWorkspaceAccess: Boolean(pairing.serviceWorkspaceAccess),
            status: "active",
            credentialHash: hashValue(credential),
            createdAt: nowIso(),
            lastSeenAt: nowIso(),
            revokedAt: null,
            revokedBy: null,
            lastOperatorName: null,
          }
        : {
            churchId: pairing.churchId,
            label: pairing.label,
            surfaceType: pairing.surfaceType,
            outputId: pairing.outputId ?? null,
            status: "active",
            credentialHash: hashValue(credential),
            createdAt: nowIso(),
            lastSeenAt: nowIso(),
            revokedAt: null,
            revokedBy: null,
          };
    const deviceCollection =
      request.kind === "workstation"
        ? COLLECTIONS.workstationDevices
        : COLLECTIONS.displayDevices;
    transaction.set(db.collection(deviceCollection).doc(deviceId), device);
    transaction.update(pairingRef, {
      status: "redeemed",
      redeemedAt: nowIso(),
      ...(request.kind === "workstation"
        ? { workstationDeviceId: deviceId }
        : { displayDeviceId: deviceId }),
    });
    transaction.update(requestRef, {
      status: "redeemed",
      redeemedAt: nowIso(),
      pairingTokenPlaintext: null,
    });
    return {
      credential,
      deviceId,
      device,
      pairingChurchId: pairing.churchId,
      kind: request.kind,
    };
  });
};

/** Test-only override for Firebase Auth verifyIdToken (invite accept happy paths). */
let verifyIdTokenForServerTests = null;

const verifyIdToken = async (idToken) => {
  if (
    process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT === "1" &&
    typeof verifyIdTokenForServerTests === "function"
  ) {
    return verifyIdTokenForServerTests(idToken);
  }
  const auth = requireFirebaseAdmin();
  return auth.verifyIdToken(idToken);
};

/**
 * Injects a verifyIdToken stand-in for in-memory server tests.
 * Pass null to clear. Refuses when Firestore is configured.
 */
export const setVerifyIdTokenForServerTests = (fn) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setVerifyIdTokenForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "setVerifyIdTokenForServerTests refuses to run while Firestore is configured",
    );
  }
  verifyIdTokenForServerTests = typeof fn === "function" ? fn : null;
};

export const setFirebaseAuthForServerTests = (auth) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error("setFirebaseAuthForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1");
  }
  if (authRuntimeInfo.hasFirebaseAdmin && !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error("setFirebaseAuthForServerTests refuses to run with Firebase Admin configured");
  }
  if (auth !== null && auth !== undefined && typeof auth !== "object") {
    throw new TypeError("The Firebase Auth test override must be an object or null.");
  }
  firebaseAuthForServerTests = auth || null;
};

export const setChurchContentDatabaseProvisionersForServerTests = (provisioners) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error("setChurchContentDatabaseProvisionersForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1");
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error("setChurchContentDatabaseProvisionersForServerTests refuses to run with Firebase configured");
  }
  if (provisioners !== null && provisioners !== undefined &&
      (typeof provisioners.ensureDatabase !== "function" ||
       typeof provisioners.provisionInitialOutline !== "function")) {
    throw new TypeError("Both church content database provisioning test functions are required.");
  }
  churchContentDatabaseProvisionersForServerTests = provisioners || null;
};

/**
 * Injects a sendEmail stand-in for in-memory server tests.
 * Pass null to clear. Refuses when Firestore is configured.
 */
export const setSendEmailForServerTests = (fn) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setSendEmailForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "setSendEmailForServerTests refuses to run while Firestore is configured",
    );
  }
  sendEmailForServerTests = typeof fn === "function" ? fn : null;
};

export const setIntakeDigestProviderTimeoutForServerTests = (timeoutMs) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setIntakeDigestProviderTimeoutForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  intakeDigestProviderTimeoutForServerTests =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : null;
};

export const setIntakeNotifyRecipientsForServerTests = (recipients) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setIntakeNotifyRecipientsForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "setIntakeNotifyRecipientsForServerTests refuses to run while Firestore is configured",
    );
  }
  intakeNotifyRecipientsForServerTests = Array.isArray(recipients)
    ? [...recipients]
    : null;
};

export const setIntakeDigestSchedulingFailureForServerTests = (shouldFail) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setIntakeDigestSchedulingFailureForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  intakeDigestSchedulingFailureForServerTests = Boolean(shouldFail);
};

const upsertProfileFromVerifiedToken = async (
  verifiedToken,
  displayNameOverride,
) => {
  const email = normalizeEmail(verifiedToken.email || "");
  if (!email) {
    throw httpError(400, "This account is missing an email address.");
  }
  let fromToken = String(
    displayNameOverride ||
      verifiedToken.name ||
      verifiedToken.displayName ||
      "",
  ).trim();

  let authRecord = null;
  try {
    const auth = requireFirebaseAdmin();
    authRecord = await auth.getUser(verifiedToken.uid);
  } catch (error) {
    logAuthEvent("warn", "auth.profile.user_record", {
      message: error.message,
    });
  }

  if (!fromToken) {
    try {
      fromToken = String(authRecord?.displayName || "").trim();
    } catch (error) {
      logAuthEvent("warn", "auth.profile.display_name", {
        message: error.message,
      });
    }
  }

  return upsertUserProfile({
    uid: verifiedToken.uid,
    email,
    primaryEmail: authRecord?.email || email,
    linkedMethods: extractLinkedMethodsFromAuthRecord(authRecord),
    displayName: fromToken || undefined,
  });
};

const buildHumanBootstrap = async ({
  req,
  user,
  church,
  membership,
  device,
  authorizationCredential = null,
  trustedDeviceRevision = null,
  profileDisplayName = "",
  csrfToken: csrfTokenOverride = undefined,
}) => {
  const projected = projectMembershipForLegacyEndpoints({ membership, church });
  if (!projected.valid) throw authorizationStateUnavailable();
  const compatibilityMembership = projected.membership;
  const permissions = await normalizeMembershipPermissionsForChurch({
    permissions: compatibilityMembership.permissions,
    role: compatibilityMembership.role,
    churchId: church.churchId,
  });
  const bootstrap = {
    authenticated: true,
    credentialActive: true,
    sessionKind: SESSION_KIND_HUMAN,
    churchId: church.churchId,
    churchName: church.name || "",
    churchStatus: church.status,
    recoveryEmail: church.recoveryEmail || "",
    csrfToken:
      typeof csrfTokenOverride === "string" && csrfTokenOverride
        ? csrfTokenOverride
        : ensureSessionCsrfToken(req),
    database: church.contentDatabaseKey,
    uploadPreset: church.cloudinaryUploadPreset || "bpqu4ma5",
    role: compatibilityMembership.role,
    membership: {
      membershipId: membership.membershipId || membership.id || membershipIdFor({
        churchId: church.churchId,
        userId: user.uid,
      }),
      churchId: church.churchId,
      active: membership.status === "active",
      permissionsRevision: membershipPermissionRevision(membership),
      policyVersion: membership.authorizationPolicyVersion || AUTHORIZATION_POLICY_VERSION,
    },
    controllerAccess: normalizeControllerAccess(
      compatibilityMembership.role === "admin" ? "full" : compatibilityMembership.controllerAccess ?? compatibilityMembership.appAccess,
      "view",
    ),
    appAccess: legacyAppAccessForController(
      normalizeControllerAccess(
        compatibilityMembership.role === "admin" ? "full" : compatibilityMembership.controllerAccess ?? compatibilityMembership.appAccess,
        "view",
      ),
    ),
    permissions,
    boardAccess: effectiveBoardAccess({
      sessionKind: SESSION_KIND_HUMAN,
      role: compatibilityMembership.role,
      controllerAccess: normalizeControllerAccess(
        compatibilityMembership.role === "admin" ? "full" : compatibilityMembership.controllerAccess ?? compatibilityMembership.appAccess,
        "view",
      ),
      permissions,
    }),
    notifications: normalizeMembershipNotifications(membership.notifications),
    // Which switches to render. Sent rather than derived client-side so the
    // catalog has one owner; a client that hardcoded it would drift the first
    // time a category is added or an audience rule changes.
    notificationCategories: visibleNotificationCategories({
      teamScopes: String(user.primaryEmail || user.email || "").trim()
        ? permissions.teamScopes : {},
    }),
    user: {
      uid: user.uid,
      email: user.email,
      primaryEmail: user.primaryEmail || user.email,
      linkedMethods: normalizeLinkedMethods(user.linkedMethods || []),
      displayName: String(profileDisplayName || "").trim(),
    },
    device: {
      deviceId: device?.deviceId || null,
      label: device?.label || null,
      operatorName: null,
      surfaceType: null,
    },
    authorizationScope: {
      membershipRevision: membershipPermissionRevision(membership),
      applicationCredentialId: authorizationCredential?.applicationCredentialId || null,
      applicationCredentialRevision: authorizationCredential
        ? applicationCredentialAuthorizationRevision(authorizationCredential) : null,
      trustedDeviceId: device?.deviceId || null,
      trustedDeviceRevision: trustedDeviceRevision ??
        (Number.isSafeInteger(device?.authorizationRevision) ? device.authorizationRevision : null),
    },
  };
  Object.defineProperty(bootstrap, AUTHORIZATION_SHADOW_FACTS, {
    value: {
      source: projected.source,
      grants: Array.isArray(membership.authorizationGrants) ? membership.authorizationGrants : [],
    },
  });
  return bootstrap;
};

/**
 * Booth / Current Service Workspace grant on a paired workstation.
 * When true: Services edit + Teams view (roster in the workspace) + mic
 * assignment writes. When false/absent: legacy plan view only, no roster.
 */
const hasWorkstationServiceWorkspaceAccess = (workstationOrBootstrap) => {
  if (!workstationOrBootstrap || typeof workstationOrBootstrap !== "object") {
    return false;
  }
  if (workstationOrBootstrap.serviceWorkspaceAccess === true) {
    return true;
  }
  const permissions = workstationOrBootstrap.permissions;
  return (
    permissions?.services === "edit" &&
    (permissions?.teams === "view" || permissions?.teams === "edit")
  );
};

const buildWorkstationPermissions = (workstation) => {
  if (hasWorkstationServiceWorkspaceAccess(workstation)) {
    return { teams: "view", services: "edit", teamScopes: {} };
  }
  // Default: see saved Service Plans only. No Teams roster (member PII).
  return { teams: "none", services: "view", teamScopes: {} };
};

/** Stable actor id for audit fields (human uid or workstation:<deviceId>). */
export const getSessionActorUid = (bootstrap) => {
  if (bootstrap?.user?.uid) return bootstrap.user.uid;
  const deviceId = bootstrap?.device?.deviceId;
  if (
    bootstrap?.sessionKind === SESSION_KIND_WORKSTATION &&
    typeof deviceId === "string" &&
    deviceId
  ) {
    return `workstation:${deviceId}`;
  }
  return null;
};

const buildWorkstationBootstrap = ({ req, church, workstation }) => ({
  authenticated: true,
  credentialActive: true,
  sessionKind: SESSION_KIND_WORKSTATION,
  churchId: church.churchId,
  churchName: church.name || "",
  churchStatus: church.status,
  recoveryEmail: church.recoveryEmail || "",
  csrfToken: req.session?.auth ? ensureSessionCsrfToken(req) : null,
  database: church.contentDatabaseKey,
  uploadPreset: church.cloudinaryUploadPreset || "bpqu4ma5",
  role: null,
  appAccess: workstation.appAccess,
  boardAccess: effectiveBoardAccess({
    sessionKind: SESSION_KIND_WORKSTATION,
    appAccess: workstation.appAccess,
  }),
  // appAccess still controls presentation surfaces. Service/Teams permissions
  // come from serviceWorkspaceAccess on the device (see pairing).
  permissions: buildWorkstationPermissions(workstation),
  user: null,
  device: {
    deviceId: workstation.deviceId,
    churchId: workstation.churchId || church.churchId,
    eligible: workstation.status === "active" && !workstation.revokedAt,
    deviceRevision: Number.isSafeInteger(workstation.deviceRevision) && workstation.deviceRevision > 0
      ? workstation.deviceRevision : 1,
    label: workstation.label,
    operatorName: workstation.lastOperatorName || null,
    serviceWorkspaceAccess: hasWorkstationServiceWorkspaceAccess(workstation),
    surfaceType: null,
  },
  authorizationScope: {
    deviceRevision: Number.isSafeInteger(workstation.deviceRevision) && workstation.deviceRevision > 0
      ? workstation.deviceRevision : 1,
  },
});

const buildDisplayBootstrap = ({ church, display }) => ({
  authenticated: true,
  credentialActive: true,
  sessionKind: SESSION_KIND_DISPLAY,
  churchId: church.churchId,
  churchName: church.name || "",
  churchStatus: church.status,
  recoveryEmail: church.recoveryEmail || "",
  csrfToken: null,
  database: church.contentDatabaseKey,
  uploadPreset: church.cloudinaryUploadPreset || "bpqu4ma5",
  role: null,
  appAccess: "view",
  boardAccess: { moderate: false, administer: false },
  user: null,
  device: {
    deviceId: display.deviceId,
    churchId: display.churchId || church.churchId,
    eligible: display.status === "active" && !display.revokedAt,
    deviceRevision: Number.isSafeInteger(display.deviceRevision) && display.deviceRevision > 0
      ? display.deviceRevision : 1,
    label: display.label,
    operatorName: null,
    surfaceType: display.surfaceType,
    outputId: display.outputId ?? null,
    settings: display.settings ?? null,
  },
  authorizationScope: {
    deviceRevision: Number.isSafeInteger(display.deviceRevision) && display.deviceRevision > 0
      ? display.deviceRevision : 1,
  },
});

const buildRealtimeAuthUid = ({ sessionKind, userId, deviceId, applicationCredentialId }) => {
  if (sessionKind === SESSION_KIND_HUMAN && userId) {
    if (applicationCredentialId) {
      const credentialDigest = crypto.createHash("sha256")
        .update(`${String(userId)}:${String(applicationCredentialId)}`)
        .digest("hex")
        .slice(0, 40);
      return `human_${credentialDigest}`;
    }
    return userId;
  }
  if (sessionKind === SESSION_KIND_WORKSTATION && deviceId) {
    return `workstation_${deviceId}`;
  }
  if (sessionKind === SESSION_KIND_DISPLAY && deviceId) {
    return `display_${deviceId}`;
  }
  throw httpError(401, "A valid authenticated session is required.");
};

const REQUEST_BOOTSTRAP_RESOLUTIONS = Symbol("requestBootstrapResolutions");
const HUMAN_CREDENTIAL_RESOLUTION = Symbol("humanCredentialResolution");

const memoizeRequestResolution = (req, key, resolve) => {
  let resolutions = req[REQUEST_BOOTSTRAP_RESOLUTIONS];
  if (!resolutions) {
    resolutions = new Map();
    Object.defineProperty(req, REQUEST_BOOTSTRAP_RESOLUTIONS, {
      configurable: false,
      enumerable: false,
      value: resolutions,
      writable: false,
    });
  }
  if (resolutions.has(key)) return resolutions.get(key);
  const promise = Promise.resolve().then(resolve);
  resolutions.set(key, promise);
  return promise;
};

const resolveRequestBootstrapUncached = async (req) => {
  const humanBootstrap = await resolveHumanBootstrap(req);
  if (humanBootstrap) {
    return humanBootstrap;
  }

  const { workstationToken, displayToken } = parseDeviceTokens(req);
  const workstationBootstrap = await getWorkstationBootstrap(
    req,
    workstationToken,
  );
  if (workstationBootstrap) {
    return workstationBootstrap;
  }

  const displayBootstrap = await getDisplayBootstrap(req, displayToken);
  if (displayBootstrap) {
    return displayBootstrap;
  }

  return null;
};

export const resolveRequestBootstrap = (req) =>
  memoizeRequestResolution(req, "request", () =>
    resolveRequestBootstrapUncached(req),
  );

/** Re-resolves current credentials and membership state without request caching. */
export const resolveRequestBootstrapFresh = (req) =>
  resolveRequestBootstrapUncached(req);

const getHumanContext = async ({ uid, churchId }) => {
  const user = await getUserByUid(uid);
  if (!user) {
    throw httpError(401, "Authentication required");
  }
  const membership = await getMembershipForUser(uid, churchId);
  if (!membership || membership.status !== "active") {
    throw httpError(403, "No active church membership was found.");
  }
  const church = await getChurchById(membership.churchId);
  if (!church) {
    throw httpError(404, "Church not found");
  }
  return { user, membership, church };
};

const resolveHumanProfileDisplayName = async (user) => {
  const fromProfile = String(user?.displayName || "").trim();
  try {
    const auth = requireFirebaseAdmin();
    const record = await auth.getUser(user.uid);
    const fromAuth = String(record.displayName || "").trim();
    if (fromAuth) {
      return fromAuth;
    }
  } catch (error) {
    logAuthEvent("warn", "auth.bootstrap.display_name", {
      message: error.message,
    });
  }
  return fromProfile;
};

const establishHumanSession = async ({
  req,
  user,
  church,
  membership,
  device,
}) => {
  if (typeof req.session?.regenerate === "function") {
    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
  ensureSessionCsrfToken(req);
  req.session.auth = {
    sessionKind: SESSION_KIND_HUMAN,
    userId: user.uid,
    churchId: church.churchId,
    deviceId: device?.deviceId || null,
    issuedAt: Date.now(),
  };
  const profileDisplayName = await resolveHumanProfileDisplayName(user);
  return buildHumanBootstrap({
    req,
    user,
    church,
    membership,
    device,
    profileDisplayName,
  });
};

const establishWorkstationSession = async ({ req, church, workstation }) => {
  // A durable workstation token may be used after the cookie-backed session
  // expired or disappeared with a dyno. Rotate the session id before restoring
  // auth state so recovery cannot reuse a potentially fixed session id.
  if (typeof req.session?.regenerate === "function") {
    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
  ensureSessionCsrfToken(req);
  req.session.auth = {
    sessionKind: SESSION_KIND_WORKSTATION,
    churchId: church.churchId,
    deviceId: workstation.deviceId,
    issuedAt: Date.now(),
  };
  return buildWorkstationBootstrap({ req, church, workstation });
};

const destroySession = (req) =>
  new Promise((resolve) => {
    if (!req.session) {
      resolve();
      return;
    }
    req.session.destroy(() => resolve());
  });

const resolveVerificationEmail = (user) =>
  String(user?.primaryEmail || user?.email || "").trim() || null;

const getVerificationEmailForChallenge = async (pendingAuthId) => {
  const challenge = await getEmailChallenge(pendingAuthId);
  if (!challenge) {
    return null;
  }
  if (challenge.lockedAt) {
    return null;
  }
  if (new Date(challenge.expiresAt).getTime() < Date.now()) {
    return null;
  }
  const user = await getUserByUid(challenge.userId);
  return user ? resolveVerificationEmail(user) : null;
};

const createEmailChallenge = async ({
  user,
  church,
  membership,
  fingerprintHash,
  deviceLabel,
  platformType,
}) => {
  const pendingAuthId = createId("pending");
  const code = createNumericCode();
  const payload = {
    userId: user.uid,
    churchId: church.churchId,
    membershipId: membership.membershipId,
    fingerprintHash,
    deviceLabel: deviceLabel || "",
    platformType: platformType || "",
    codeHash: hashValue(code),
    failedAttempts: 0,
    lockedAt: null,
    lastFailedAt: null,
    createdAt: nowIso(),
    expiresAt: new Date(Date.now() + EMAIL_CODE_TTL_MS).toISOString(),
  };
  await setDoc(COLLECTIONS.emailCodeChallenges, pendingAuthId, payload);
  const loginWithCodeUrl = `${APP_BASE_URL}/#/login?code=${encodeURIComponent(
    code,
  )}&pendingAuthId=${encodeURIComponent(pendingAuthId)}`;
  const signInEmail = await renderSignInCodeEmail(code, {
    loginWithCodeUrl,
    expiresIn: formatEmailCodeExpiry(EMAIL_CODE_TTL_MS),
  });
  await sendEmail({
    to: user.email,
    subject: "Your WorshipSync verification code",
    textBody: signInEmail.text,
    htmlBody: signInEmail.html,
    fromEmail: resendFromEmail,
    tags: {
      category: "sign_in_code",
      churchId: church.churchId,
      userId: user.uid,
    },
  });
  await addSecurityEvent({
    type: "email_code_sent",
    churchId: church.churchId,
    userId: user.uid,
    label: deviceLabel || null,
  });
  return {
    requiresEmailCode: true,
    pendingAuthId,
    verificationEmail: resolveVerificationEmail(user),
  };
};

const getEmailChallenge = async (pendingAuthId) => {
  const challenge = await getDoc(
    COLLECTIONS.emailCodeChallenges,
    pendingAuthId,
  );
  return challenge ? { pendingAuthId: challenge.id, ...challenge } : null;
};

const recordFailedEmailChallengeAttempt = async (challenge) => {
  const timestamp = nowIso();
  const failedAttempts = Number(challenge.failedAttempts || 0) + 1;
  const shouldLock = failedAttempts >= EMAIL_CODE_MAX_ATTEMPTS;
  const updates = {
    failedAttempts,
    lastFailedAt: timestamp,
    ...(shouldLock
      ? {
          lockedAt: timestamp,
          expiresAt: timestamp,
        }
      : {}),
  };

  await setDoc(
    COLLECTIONS.emailCodeChallenges,
    challenge.pendingAuthId,
    updates,
    { merge: true },
  );

  await addSecurityEvent({
    type: shouldLock ? "email_code_locked" : "email_code_failed",
    churchId: challenge.churchId,
    userId: challenge.userId,
    failedAttempts,
  });

  return { failedAttempts, shouldLock };
};

/** Active challenge for this user + device; used to avoid sending a new email on refresh. */
const findActiveEmailChallengeForDevice = async ({
  userId,
  fingerprintHash,
}) => {
  const challenges = await queryDocs(
    COLLECTIONS.emailCodeChallenges,
    [
      { field: "userId", value: userId },
      { field: "fingerprintHash", value: fingerprintHash },
    ],
    { limit: 50 },
  );
  const now = Date.now();
  const valid = challenges.filter((c) => {
    const exp = c.expiresAt ? new Date(c.expiresAt).getTime() : 0;
    return exp > now && !c.lockedAt;
  });
  if (valid.length === 0) {
    return null;
  }
  valid.sort(
    (a, b) =>
      new Date(b.createdAt || 0).getTime() -
      new Date(a.createdAt || 0).getTime(),
  );
  return valid[0];
};

const resolveHumanSignInDecision = async ({
  user,
  church,
  membership,
  fingerprintHash,
  deviceLabel,
  platformType,
  requestNewCode = true,
}) => {
  const trustedDevice = await getTrustedHumanDeviceByFingerprint({
    userId: user.uid,
    fingerprintHash,
  });
  if (trustedDevice) {
    await setDoc(
      COLLECTIONS.trustedHumanDevices,
      trustedDevice.deviceId,
      { lastSeenAt: nowIso() },
      { merge: true },
    );
    return {
      type: "trusted_device",
      trustedDevice,
    };
  }

  const existingChallenge = await findActiveEmailChallengeForDevice({
    userId: user.uid,
    fingerprintHash,
  });
  if (existingChallenge) {
    return {
      type: "requires_email_code",
      pendingAuthId: existingChallenge.id,
      verificationEmail: resolveVerificationEmail(user),
    };
  }

  if (requestNewCode === false) {
    return { type: "no_new_code" };
  }

  const pending = await createEmailChallenge({
    user,
    church,
    membership,
    fingerprintHash,
    deviceLabel,
    platformType,
  });
  return {
    type: "requires_email_code",
    pendingAuthId: pending.pendingAuthId,
    verificationEmail: pending.verificationEmail,
  };
};

const verifySupportPrincipal = async (req) => {
  const token = getBearerToken(req);
  if (!token) {
    throw httpError(401, "Support authentication required");
  }
  const claims = await verifyIdToken(token);
  if (!claims.worshipsyncSupport) {
    throw httpError(403, "Support access required");
  }
  return claims;
};

const createChurchWithRootAdmin = async ({
  uid,
  email,
  displayName,
  churchName,
  churchId,
  provisioningAttempt,
}) => {
  const db = requireFirestore();
  const existingChurch = await getChurchById(churchId);
  if (existingChurch) {
    throw httpError(409, "A church already exists for this registration attempt.");
  }
  const existingMembership = await getMembershipForUser(uid);
  if (existingMembership) {
    throw httpError(409, "This account already belongs to a church.");
  }

  // Content libraries replicate from CouchDB `worship-sync-<key>`. Create that
  // DB before the church membership so a new church is never left pointing at
  // a missing remote (controller hangs on "Songs are loading...").
  await ensureChurchContentDatabase(churchId);
  await setDoc(COLLECTIONS.churchCreationAttempts, churchId, {
    contentDatabaseReady: true,
    updatedAt: nowIso(),
  }, { merge: true });
  const createdAt = nowIso();
  // Initial outlines are provisioned before the church becomes visible, so
  // independent idle controllers never race to create registry revisions.
  await provisionChurchInitialOutline(churchId, { createdAt });
  await setDoc(COLLECTIONS.churchCreationAttempts, churchId, {
    initialOutlineReady: true,
    updatedAt: nowIso(),
  }, { merge: true });

  const church = {
    churchId,
    name: churchName,
    status: CHURCH_STATUS_ACTIVE,
    adminCount: 1,
    recoveryEmail: normalizeEmail(email),
    contentDatabaseKey: churchId,
    firebaseNamespace: churchId,
    cloudinaryUploadPreset: "bpqu4ma5",
    createdAt,
    createdByUid: uid,
  };
  const membershipId = membershipIdFor({ churchId, userId: uid });
  const membership = {
    membershipId,
    churchId,
    userId: uid,
    role: "admin",
    authorizationState: createLegacyAuthoritativeMembershipState(),
    controllerAccess: "full",
    appAccess: "full",
    permissions: normalizeMembershipPermissions(null, "admin"),
    status: "active",
    permissionsRevision: 1,
    authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
    authorizationUpdatedAt: nowIso(),
    createdAt: nowIso(),
    createdByUid: uid,
  };
  const membershipEvent = membershipAuthorizationOutboxEvent(
    membership,
    membership.authorizationUpdatedAt,
  );

  if (db) {
    await db.runTransaction(async (transaction) => {
      const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
      const attemptRef = db.collection(COLLECTIONS.churchCreationAttempts).doc(churchId);
      const [churchSnapshot, attemptSnapshot, existingMemberships] = await Promise.all([
        transaction.get(churchRef),
        transaction.get(attemptRef),
        transaction.get(
          db
            .collection(COLLECTIONS.memberships)
            .where("userId", "==", uid)
            .where("status", "==", "active")
            .limit(1),
        ),
      ]);
      if (churchSnapshot.exists) {
        throw httpError(409, "A church already exists for this registration attempt.");
      }
      if (attemptSnapshot.exists) {
        const existingAttempt = attemptSnapshot.data();
        if (existingAttempt.uid !== uid || existingAttempt.normalizedEmail !== normalizeEmail(email) ||
            existingAttempt.attemptIdHash !== provisioningAttempt.attemptIdHash) {
          throw httpError(409, "This registration attempt belongs to another account.");
        }
      }
      if (!existingMemberships.empty) {
        throw httpError(409, "This account already belongs to a church.");
      }
      transaction.set(
        churchRef,
        church,
      );
      transaction.set(
        db.collection(COLLECTIONS.memberships).doc(membershipId),
        membership,
      );
      stageAuthorizationOutboxEvent(transaction, db, membershipEvent);
      transaction.set(
        db.collection(COLLECTIONS.users).doc(uid),
        {
          uid,
          email: normalizeEmail(email),
          normalizedEmail: normalizeEmail(email),
          displayName: displayName || email,
          createdAt: nowIso(),
          lastLoginAt: nowIso(),
          migrationSource: "firebase-auth",
        },
        { merge: true },
      );
      transaction.set(attemptRef, {
        ...(attemptSnapshot.exists ? attemptSnapshot.data() : {}),
        ...provisioningAttempt,
        contentDatabaseReady: true,
        initialOutlineReady: true,
        status: "committed",
        updatedAt: nowIso(),
        committedAt: nowIso(),
      });
    });
  } else {
    const attempt = await getDoc(COLLECTIONS.churchCreationAttempts, churchId);
    if (attempt && (attempt.uid !== uid || attempt.normalizedEmail !== normalizeEmail(email) ||
        attempt.attemptIdHash !== provisioningAttempt.attemptIdHash)) {
      throw httpError(409, "This registration attempt belongs to another account.");
    }
    await setDoc(COLLECTIONS.churches, churchId, church);
    await setDoc(COLLECTIONS.memberships, membershipId, membership);
    await setDoc(
      COLLECTIONS.authorizationOutbox,
      membershipEvent.eventId,
      membershipEvent,
    );
    await setDoc(
      COLLECTIONS.users,
      uid,
      {
        uid,
        email: normalizeEmail(email),
        normalizedEmail: normalizeEmail(email),
        displayName: displayName || email,
        createdAt: nowIso(),
        lastLoginAt: nowIso(),
        migrationSource: "firebase-auth",
      },
      { merge: true },
    );
    await setDoc(COLLECTIONS.churchCreationAttempts, churchId, {
      ...(attempt || {}),
      ...provisioningAttempt,
      contentDatabaseReady: true,
      initialOutlineReady: true,
      status: "committed",
      updatedAt: nowIso(),
      committedAt: nowIso(),
    });
  }

  await dispatchAuthorizationOutboxBestEffort(membershipEvent.eventId);
  return { church, membership };
};

const acceptInviteMembership = async ({ invite, user }) => {
  const churchId = invite.churchId;
  const membershipId = membershipIdFor({ churchId, userId: user.uid });
  const db = requireFirestore();

  const recordLinkConflict = async (memberId) => {
    try {
      await addSecurityEvent({
        type: "team_member_link_conflict",
        churchId,
        userId: user.uid,
        memberId,
        source: "invite",
      });
    } catch (auditError) {
      logAuthEvent("warn", "team.roster.link-conflict.audit_failed", {
        churchId,
        memberId,
        message: auditError instanceof Error ? auditError.message : String(auditError),
      });
    }
  };

  if (db) {
    let transactionResult;
    try {
      transactionResult = await db.runTransaction(async (transaction) => {
        const inviteRef = db.collection(COLLECTIONS.invites).doc(invite.inviteId);
        const membershipRef = db
          .collection(COLLECTIONS.memberships)
          .doc(membershipId);
        const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);

        const inviteSnap = await transaction.get(inviteRef);
        if (!inviteSnap.exists) {
          throw httpError(404, "Invite not found");
        }
        const membershipSnap = await transaction.get(membershipRef);
        const inviteData = inviteSnap.data();
        if (inviteData.churchId !== churchId) {
          throw httpError(404, "Invite not found");
        }
        if (inviteData.status !== "pending") {
          if (inviteData.status === "revoked") {
            throw httpError(400, "This invite was revoked.");
          }
          throw httpError(400, "This invite is not active");
        }
        if (new Date(inviteData.expiresAt).getTime() < Date.now()) {
          transaction.update(inviteRef, { status: "expired" });
          return { expired: true };
        }
        if (inviteData.authorizationGrants !== undefined &&
            (!Array.isArray(inviteData.authorizationGrants) || inviteData.authorizationGrants.length > 0)) {
          throw httpError(409, "This invitation's grants require grant-aware review before it can be accepted.");
        }
        if (!["admin", "member"].includes(inviteData.role)) {
          throw httpError(409, "This invitation has no safe, explicit membership role. Ask the sender to issue a new invite.");
        }

        const acceptedControllerAccess = normalizeControllerAccess(
          inviteData.controllerAccess ?? inviteData.appAccess,
          "view",
        );
        const acceptedInvite = {
          ...invite,
          ...inviteData,
          inviteId: invite.inviteId,
          churchId,
          role: inviteData.role,
          controllerAccess: acceptedControllerAccess,
          appAccess: legacyAppAccessForController(acceptedControllerAccess),
          permissions: await normalizeMembershipPermissionsForChurch({
            permissions: inviteData.permissions,
            role: inviteData.role,
            churchId,
            transaction,
          }),
          createdAt: inviteData.createdAt || nowIso(),
          createdByUid: inviteData.createdByUid,
        };

        const userActiveMembershipsSnap = await transaction.get(
          db
            .collection(COLLECTIONS.memberships)
            .where("userId", "==", user.uid)
            .where("status", "==", "active"),
        );
        const inviteMembershipConflict = getInviteMembershipConflict({
          userId: user.uid,
          invitedChurchId: churchId,
          activeMemberships: userActiveMembershipsSnap.docs.map((d) => ({
            userId: d.get("userId"),
            churchId: d.get("churchId"),
            status: d.get("status"),
          })),
        });
        if (inviteMembershipConflict) {
          throw httpError(
            inviteMembershipConflict.statusCode,
            inviteMembershipConflict.message,
          );
        }

        const adminSnapshot = await transaction.get(
          db
            .collection(COLLECTIONS.memberships)
            .where("churchId", "==", churchId)
            .where("role", "==", "admin")
            .where("status", "==", "active"),
        );
        const linkPlan = inviteData.memberId
          ? await volunteerIdentityOperations.prepareRosterMemberLink({
              churchId,
              memberId: inviteData.memberId,
              userId: user.uid,
              actorUid: user.uid,
              source: "invite",
              auditEvent: {
                type: "team_member_linked",
                churchId,
                userId: user.uid,
                memberId: inviteData.memberId,
                source: "invite",
              },
              membershipIsBeingCreated: true,
              db,
              transaction,
            })
          : null;

        const previousMembership = membershipSnap.exists
          ? { membershipId, ...membershipSnap.data() }
          : null;
        const authorizationTransition = prepareInviteMembershipAuthorization(previousMembership);
        const nextMembershipBase = {
          membershipId,
          churchId,
          userId: user.uid,
          role: acceptedInvite.role,
          controllerAccess: acceptedInvite.controllerAccess,
          appAccess: acceptedInvite.appAccess,
          permissions: acceptedInvite.permissions,
          status: "active",
          createdAt: acceptedInvite.createdAt,
          createdByUid: acceptedInvite.createdByUid,
          ...authorizationTransition.fields,
        };
        const revised = previousMembership
          ? makeMembershipAuthorizationChange(previousMembership, nextMembershipBase)
          : {
              membership: {
                ...nextMembershipBase,
                permissionsRevision: 1,
                authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
                authorizationUpdatedAt: nowIso(),
              },
            };
        const membershipEvent = membershipAuthorizationOutboxEvent(
          revised.membership,
          revised.membership.authorizationUpdatedAt,
        );
        const authorizationAuditEvent = authorizationTransition.revokedGrantCount
          ? createSecurityEventRecord({
              type: "invitation_reactivated_membership_grants_revoked",
              churchId,
              userId: user.uid,
              targetUserId: user.uid,
              revokedGrantCount: authorizationTransition.revokedGrantCount,
              permissionsRevision: revised.membership.permissionsRevision,
            })
          : null;
        transaction.set(membershipRef, revised.membership);
        stageAuthorizationOutboxEvent(transaction, db, membershipEvent);
        if (authorizationAuditEvent) {
          transaction.create(db.collection(COLLECTIONS.securityEvents).doc(authorizationAuditEvent.eventId), authorizationAuditEvent);
        }

        const nextAdminCount =
          adminSnapshot.docs.some((doc) => doc.id === membershipId) ||
          acceptedInvite.role !== "admin"
            ? adminSnapshot.size
            : adminSnapshot.size + 1;
        transaction.update(churchRef, {
          adminCount: nextAdminCount,
          status:
            nextAdminCount > 0 ? CHURCH_STATUS_ACTIVE : CHURCH_STATUS_NEEDS_ADMIN,
        });
        transaction.update(inviteRef, {
          status: "accepted",
          acceptedAt: nowIso(),
        });
        if (linkPlan) linkPlan.applyToTransaction(transaction);
        return {
          expired: false,
          acceptedInvite,
          authorizationOutboxEventId: membershipEvent.eventId,
          auditEvents: [authorizationAuditEvent, linkPlan?.auditEvent].filter(Boolean),
        };
      });
    } catch (error) {
      if (error.code === "VOLUNTEER_IDENTITY_CONFLICT" && invite.memberId) {
        await recordLinkConflict(invite.memberId);
      }
      throw error;
    }

    if (transactionResult?.expired) {
      throw httpError(400, "This invite has expired");
    }
    const acceptedInvite = transactionResult?.acceptedInvite;
    if (!acceptedInvite) {
      throw httpError(400, "This invite is not active");
    }
    await dispatchAuthorizationOutboxBestEffort(transactionResult.authorizationOutboxEventId);
    logCommittedSecurityEvents(transactionResult.auditEvents);
    return acceptedInvite;
  }

  let transactionResult;
  try {
    transactionResult = await withVolunteerIdentityMutationLocks(
      volunteerAccountLockKeys(churchId, user.uid, invite.memberId),
      () => withInviteMutationLock(invite.inviteId, async () => {
        const latestInvite = await getDoc(COLLECTIONS.invites, invite.inviteId);
        if (
          !latestInvite ||
          latestInvite.churchId !== churchId ||
          latestInvite.status !== "pending"
        ) {
          if (latestInvite?.status === "revoked") {
            throw httpError(400, "This invite was revoked.");
          }
          throw httpError(400, "This invite is not active");
        }
        if (new Date(latestInvite.expiresAt).getTime() < Date.now()) {
          await setDoc(
            COLLECTIONS.invites,
            invite.inviteId,
            { status: "expired" },
            { merge: true },
          );
          throw httpError(400, "This invite has expired");
        }
        if (!["admin", "member"].includes(latestInvite.role)) {
          throw httpError(409, "This invitation has no safe, explicit membership role. Ask the sender to issue a new invite.");
        }

        const acceptedControllerAccess = normalizeControllerAccess(
          latestInvite.controllerAccess ?? latestInvite.appAccess,
          "view",
        );
        const acceptedInvite = {
          ...invite,
          ...latestInvite,
          inviteId: invite.inviteId,
          churchId,
          role: latestInvite.role,
          controllerAccess: acceptedControllerAccess,
          appAccess: legacyAppAccessForController(acceptedControllerAccess),
          permissions: await normalizeMembershipPermissionsForChurch({
            permissions: latestInvite.permissions,
            role: latestInvite.role,
            churchId,
          }),
          createdAt: latestInvite.createdAt || nowIso(),
          createdByUid: latestInvite.createdByUid,
        };

        const activeRows = await queryDocs(
          COLLECTIONS.memberships,
          [
            { field: "userId", value: user.uid },
            { field: "status", value: "active" },
          ],
          { limit: 25 },
        );
        const inviteMembershipConflict = getInviteMembershipConflict({
          userId: user.uid,
          invitedChurchId: churchId,
          activeMemberships: activeRows,
        });
        if (inviteMembershipConflict) {
          throw httpError(
            inviteMembershipConflict.statusCode,
            inviteMembershipConflict.message,
          );
        }

        const linkPlan = latestInvite.memberId
          ? await volunteerIdentityOperations.prepareRosterMemberLink({
              churchId,
              memberId: latestInvite.memberId,
              userId: user.uid,
              actorUid: user.uid,
              source: "invite",
              auditEvent: {
                type: "team_member_linked",
                churchId,
                userId: user.uid,
                memberId: latestInvite.memberId,
                source: "invite",
              },
              membershipIsBeingCreated: true,
            })
          : null;

        const previousMembership = await getDoc(COLLECTIONS.memberships, membershipId);
        const authorizationTransition = prepareInviteMembershipAuthorization(previousMembership);
        const nextMembershipBase = {
          membershipId,
          churchId,
          userId: user.uid,
          role: acceptedInvite.role,
          controllerAccess: acceptedInvite.controllerAccess,
          appAccess: acceptedInvite.appAccess,
          permissions: acceptedInvite.permissions,
          status: "active",
          createdAt: acceptedInvite.createdAt,
          createdByUid: acceptedInvite.createdByUid,
          ...authorizationTransition.fields,
        };
        const revised = previousMembership
          ? makeMembershipAuthorizationChange(previousMembership, nextMembershipBase)
          : {
              membership: {
                ...nextMembershipBase,
                permissionsRevision: 1,
                authorizationPolicyVersion: AUTHORIZATION_POLICY_VERSION,
                authorizationUpdatedAt: nowIso(),
              },
            };
        const membershipEvent = membershipAuthorizationOutboxEvent(
          revised.membership,
          revised.membership.authorizationUpdatedAt,
        );
        const authorizationAuditEvent = authorizationTransition.revokedGrantCount
          ? createSecurityEventRecord({
              type: "invitation_reactivated_membership_grants_revoked",
              churchId,
              userId: user.uid,
              targetUserId: user.uid,
              revokedGrantCount: authorizationTransition.revokedGrantCount,
              permissionsRevision: revised.membership.permissionsRevision,
            })
          : null;
        await setDoc(
          COLLECTIONS.memberships,
          membershipId,
          revised.membership,
        );
        await setDoc(COLLECTIONS.authorizationOutbox, membershipEvent.eventId, membershipEvent);
        if (authorizationAuditEvent) {
          await setDoc(COLLECTIONS.securityEvents, authorizationAuditEvent.eventId, authorizationAuditEvent);
        }
        const memberships = await listMembershipsForChurch(churchId);
        const adminCount = memberships.filter(
          (item) => item.role === "admin" && item.status === "active",
        ).length;
        await setDoc(
          COLLECTIONS.churches,
          churchId,
          {
            adminCount,
            status:
              adminCount > 0 ? CHURCH_STATUS_ACTIVE : CHURCH_STATUS_NEEDS_ADMIN,
          },
          { merge: true },
        );
        await setDoc(
          COLLECTIONS.invites,
          invite.inviteId,
          { status: "accepted", acceptedAt: nowIso() },
          { merge: true },
        );
        if (linkPlan) await linkPlan.applyToStore();
        return {
          acceptedInvite,
          authorizationOutboxEventId: membershipEvent.eventId,
          auditEvents: [authorizationAuditEvent, linkPlan?.auditEvent].filter(Boolean),
        };
      }),
    );
  } catch (error) {
    if (error.code === "VOLUNTEER_IDENTITY_CONFLICT" && invite.memberId) {
      await recordLinkConflict(invite.memberId);
    }
    throw error;
  }

  await dispatchAuthorizationOutboxBestEffort(transactionResult.authorizationOutboxEventId);
  logCommittedSecurityEvents(transactionResult.auditEvents);
  return transactionResult.acceptedInvite;
};

const volunteerIdentityOperations = createVolunteerIdentityOperations({
  COLLECTIONS,
  requireFirestore,
  getDoc,
  queryDocs,
  setDoc,
  deleteDoc,
  nowIso,
  httpError,
  createSecurityEventRecord,
});

const removeChurchMembership = async ({ churchId, userId, actorUid }) => {
  const membershipId = membershipIdFor({ churchId, userId });
  const db = requireFirestore();
  const fenceOperation = db
    ? await restrictiveAuthorizationFences.begin({ kind: "membership", churchId, subjectId: membershipId })
    : null;
  if (db && !fenceOperation) throw authorizationStateUnavailable();
  const buildAuditEvents = (memberIds, wasAdmin, permissionsRevision) => [
    ...(wasAdmin
      ? [
          createSecurityEventRecord({
            type: "admin_removed",
            churchId,
            userId: actorUid,
            targetUserId: userId,
          }),
        ]
      : []),
    createSecurityEventRecord({
      type: "member_removed",
      churchId,
      userId: actorUid,
      targetUserId: userId,
      permissionsRevision,
    }),
    ...(memberIds.length > 0
      ? [
          createSecurityEventRecord({
            type: "team_member_account_links_cleared",
            churchId,
            userId: actorUid,
            targetUserId: userId,
            memberIds,
            source: "church_membership_removal",
          }),
        ]
      : []),
  ];

  if (db) {
    let result;
    try {
      result = await db.runTransaction(async (transaction) => {
      const membershipRef = db
        .collection(COLLECTIONS.memberships)
        .doc(membershipId);
      const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
      const membershipSnap = await transaction.get(membershipRef);
      if (!membershipSnap.exists) {
        throw httpError(404, "Membership not found");
      }
      const membership = membershipSnap.data();
      if (
        membership.churchId !== churchId ||
        membership.userId !== userId ||
        membership.status !== "active"
      ) {
        throw httpError(404, "Membership not found");
      }
      const fenceOperationRef = await restrictiveAuthorizationFences.getForTransaction(
        transaction,
        db,
        fenceOperation,
      );
      const adminSnapshot = await transaction.get(
        db
          .collection(COLLECTIONS.memberships)
          .where("churchId", "==", churchId)
          .where("role", "==", "admin")
          .where("status", "==", "active"),
      );
      const activeAdminCount = adminSnapshot.docs.length;
      if (membership.role === "admin" && activeAdminCount <= 1) {
        throw httpError(
          400,
          "Cannot remove the last admin for this church. Invite another admin first.",
        );
      }
      const { memberIds } = await volunteerIdentityOperations.clearChurchAccountLinks({
        churchId,
        userId,
        actorUid,
        transaction,
      });
      const revised = makeMembershipAuthorizationChange(membership, {
        status: "removed",
        removedAt: nowIso(),
        removedByUid: actorUid,
      });
      const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
        transaction,
        fenceOperation,
        fenceOperationRef,
        revised.event,
      );
      transaction.update(membershipRef, revised.membership);
      stageAuthorizationOutboxEvent(transaction, db, fencedEvent);
      const nextAdminCount = Math.max(
        0,
        adminSnapshot.docs.filter((doc) => doc.id !== membershipId).length,
      );
      transaction.update(churchRef, {
        adminCount: nextAdminCount,
        status:
          nextAdminCount > 0 ? CHURCH_STATUS_ACTIVE : CHURCH_STATUS_NEEDS_ADMIN,
      });
      const auditEvents = buildAuditEvents(
        memberIds,
        membership.role === "admin",
        revised.membership.permissionsRevision,
      );
      auditEvents.forEach((event) => {
        transaction.set(
          db.collection(COLLECTIONS.securityEvents).doc(event.eventId),
          event,
        );
      });
      return {
        unlinkedMemberIds: memberIds,
        auditEvents,
        authorizationOutboxEventId: fencedEvent.eventId,
      };
      });
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
      throw error;
    }
    await dispatchAuthorizationOutboxBestEffort(result.authorizationOutboxEventId);
    result.authorizationPropagation = await authorizationPropagationFor(result.authorizationOutboxEventId);
    return result;
  } else {
    const result = await withChurchAdminMutationLock(churchId, () =>
      withVolunteerIdentityMutationLocks(
        volunteerAccountLockKeys(churchId, userId),
        async () => {
        const membership = await getDoc(COLLECTIONS.memberships, membershipId);
        if (!membership) {
          throw httpError(404, "Membership not found");
        }
        if (
          membership.churchId !== churchId ||
          membership.userId !== userId ||
          membership.status !== "active"
        ) {
          throw httpError(404, "Membership not found");
        }
        const membershipsBeforeRemoval = await listMembershipsForChurch(churchId);
        const activeAdminCount = membershipsBeforeRemoval.filter(
          (item) => item.role === "admin" && item.status === "active",
        ).length;
        if (membership.role === "admin" && activeAdminCount <= 1) {
          throw httpError(
            400,
            "Cannot remove the last admin for this church. Invite another admin first.",
          );
        }
        const { memberIds } = await volunteerIdentityOperations.clearChurchAccountLinks({
          churchId,
          userId,
          actorUid,
        });
        const revised = makeMembershipAuthorizationChange(membership, {
          status: "removed",
          removedAt: nowIso(),
          removedByUid: actorUid,
        });
        await setDoc(COLLECTIONS.memberships, membershipId, revised.membership);
        await setDoc(COLLECTIONS.authorizationOutbox, revised.event.eventId, revised.event);
        const memberships = await listMembershipsForChurch(churchId);
        const adminCount = memberships.filter(
          (item) => item.role === "admin" && item.status === "active",
        ).length;
        await setDoc(
          COLLECTIONS.churches,
          churchId,
          {
            adminCount,
            status:
              adminCount > 0 ? CHURCH_STATUS_ACTIVE : CHURCH_STATUS_NEEDS_ADMIN,
          },
          { merge: true },
        );
        const auditEvents = buildAuditEvents(
          memberIds,
          membership.role === "admin",
          revised.membership.permissionsRevision,
        );
        for (const event of auditEvents) {
          await setDoc(COLLECTIONS.securityEvents, event.eventId, event);
        }
        return {
          unlinkedMemberIds: memberIds,
          auditEvents,
          authorizationOutboxEventId: revised.event.eventId,
        };
        },
      ),
    );
    await dispatchAuthorizationOutboxBestEffort(result.authorizationOutboxEventId);
    result.authorizationPropagation = await authorizationPropagationFor(result.authorizationOutboxEventId);
    return result;
  }
};

const logCommittedSecurityEvents = (events = []) => {
  for (const event of events) {
    try {
      logAuthEvent("log", event.type || "security_event", event);
    } catch {
      // The durable security event was committed with the authoritative
      // mutation. A secondary process logger cannot turn that success into a
      // failed API response.
    }
  }
};

const demoteAdminMembership = async ({ churchId, userId, actorUid }) => {
  const membershipId = membershipIdFor({ churchId, userId });
  const db = requireFirestore();
  const fenceOperation = db
    ? await restrictiveAuthorizationFences.begin({ kind: "membership", churchId, subjectId: membershipId })
    : null;
  if (db && !fenceOperation) throw authorizationStateUnavailable();
  if (db) {
    let result;
    try {
      result = await db.runTransaction(async (transaction) => {
      const membershipRef = db
        .collection(COLLECTIONS.memberships)
        .doc(membershipId);
      const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
      const membershipSnap = await transaction.get(membershipRef);
      if (!membershipSnap.exists) {
        throw httpError(404, "Membership not found");
      }
      const membershipData = membershipSnap.data();
      if (
        membershipData.churchId !== churchId ||
        membershipData.userId !== userId ||
        membershipData.role !== "admin" ||
        membershipData.status !== "active"
      ) {
        throw httpError(400, "That member is not an active church admin.");
      }
      assertLegacyPermissionMutationAllowed(membershipData);
      const fenceOperationRef = await restrictiveAuthorizationFences.getForTransaction(
        transaction,
        db,
        fenceOperation,
      );
      const controllerAccess = normalizeControllerAccess(
        membershipData.controllerAccess ?? membershipData.appAccess,
        "full",
      );
      const adminSnapshot = await transaction.get(
        db
          .collection(COLLECTIONS.memberships)
          .where("churchId", "==", churchId)
          .where("role", "==", "admin")
          .where("status", "==", "active"),
      );
      if (adminSnapshot.docs.length <= 1) {
        throw httpError(
          400,
          "Cannot remove the last admin for this church. Invite another admin first.",
        );
      }
      const nextAdminCount = Math.max(
        0,
        adminSnapshot.docs.filter((doc) => doc.id !== membershipId).length,
      );
      if (nextAdminCount <= 0) {
        throw httpError(
          400,
          "Cannot remove the last admin for this church. Invite another admin first.",
        );
      }
      const revised = makeMembershipAuthorizationChange(membershipData, {
        role: "member",
        controllerAccess,
        appAccess: legacyAppAccessForController(controllerAccess),
        permissions: await normalizeMembershipPermissionsForChurch({
          permissions: { teamScopes: membershipData.permissions?.teamScopes },
          role: "member", churchId, transaction,
        }),
      });
      const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
        transaction,
        fenceOperation,
        fenceOperationRef,
        revised.event,
      );
      transaction.update(membershipRef, revised.membership);
      stageAuthorizationOutboxEvent(transaction, db, fencedEvent);
      transaction.update(churchRef, {
        adminCount: nextAdminCount,
        status:
          nextAdminCount > 0 ? CHURCH_STATUS_ACTIVE : CHURCH_STATUS_NEEDS_ADMIN,
      });
      const auditEvent = createSecurityEventRecord({
        type: "admin_removed",
        churchId,
        userId: actorUid,
        targetUserId: userId,
        permissionsRevision: revised.membership.permissionsRevision,
      });
      transaction.set(
        db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId),
        auditEvent,
      );
      return { auditEvents: [auditEvent], authorizationOutboxEventId: fencedEvent.eventId };
      });
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
      throw error;
    }
    await dispatchAuthorizationOutboxBestEffort(result.authorizationOutboxEventId);
    result.authorizationPropagation = await authorizationPropagationFor(result.authorizationOutboxEventId);
    return result;
  } else {
    const result = await withChurchAdminMutationLock(churchId, async () => {
      const membership = await getDoc(COLLECTIONS.memberships, membershipId);
      if (!membership) {
        throw httpError(404, "Membership not found");
      }
      if (
        membership.churchId !== churchId ||
        membership.userId !== userId ||
        membership.role !== "admin" ||
        membership.status !== "active"
      ) {
        throw httpError(400, "That member is not an active church admin.");
      }
      assertLegacyPermissionMutationAllowed(membership);
      const membershipsBeforeDemotion = await listMembershipsForChurch(churchId);
      const activeAdminCount = membershipsBeforeDemotion.filter(
        (item) => item.role === "admin" && item.status === "active",
      ).length;
      if (activeAdminCount <= 1) {
        throw httpError(
          400,
          "Cannot remove the last admin for this church. Invite another admin first.",
        );
      }
      const controllerAccess = normalizeControllerAccess(
        membership.controllerAccess ?? membership.appAccess,
        "full",
      );
      const revised = makeMembershipAuthorizationChange(membership, {
          role: "member",
          controllerAccess,
          appAccess: legacyAppAccessForController(controllerAccess),
          permissions: await normalizeMembershipPermissionsForChurch({
            permissions: { teamScopes: membership.permissions?.teamScopes },
            role: "member", churchId,
          }),
      });
      await setDoc(COLLECTIONS.memberships, membershipId, revised.membership);
      await setDoc(COLLECTIONS.authorizationOutbox, revised.event.eventId, revised.event);
      const memberships = await listMembershipsForChurch(churchId);
      const adminCount = memberships.filter(
        (item) => item.role === "admin" && item.status === "active",
      ).length;
      await setDoc(
        COLLECTIONS.churches,
        churchId,
        {
          adminCount,
          status:
            adminCount > 0 ? CHURCH_STATUS_ACTIVE : CHURCH_STATUS_NEEDS_ADMIN,
        },
        { merge: true },
      );
      const auditEvent = createSecurityEventRecord({
        type: "admin_removed",
        churchId,
        userId: actorUid,
        targetUserId: userId,
        permissionsRevision: revised.membership.permissionsRevision,
      });
      await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
      return { auditEvents: [auditEvent], authorizationOutboxEventId: revised.event.eventId };
    });
    await dispatchAuthorizationOutboxBestEffort(result.authorizationOutboxEventId);
    result.authorizationPropagation = await authorizationPropagationFor(result.authorizationOutboxEventId);
    return result;
  }
};

const promoteAdminMembership = async ({ churchId, userId, actorUid }) => {
  const membershipId = membershipIdFor({ churchId, userId });
  const db = requireFirestore();
  if (db) {
    const result = await db.runTransaction(async (transaction) => {
      const membershipRef = db
        .collection(COLLECTIONS.memberships)
        .doc(membershipId);
      const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
      const membershipSnap = await transaction.get(membershipRef);
      if (!membershipSnap.exists) {
        throw httpError(404, "Membership not found");
      }
      const membershipData = membershipSnap.data();
      if (membershipData.status !== "active") {
        throw httpError(400, "Only active members can be made admins.");
      }
      assertLegacyPermissionMutationAllowed(membershipData);
      if (membershipData.role === "admin") {
        throw httpError(400, "That member is already a church admin.");
      }
      const adminSnapshot = await transaction.get(
        db
          .collection(COLLECTIONS.memberships)
          .where("churchId", "==", churchId)
          .where("role", "==", "admin")
          .where("status", "==", "active"),
      );
      const nextAdminCount = adminSnapshot.docs.some(
        (doc) => doc.id === membershipId,
      )
        ? adminSnapshot.size
        : adminSnapshot.size + 1;
      const revised = makeMembershipAuthorizationChange(membershipData, {
        role: "admin",
        controllerAccess: "full",
        appAccess: "full",
        permissions: await normalizeMembershipPermissionsForChurch({
          permissions: membershipData.permissions,
          role: "admin", churchId, transaction,
        }),
      });
      transaction.update(membershipRef, revised.membership);
      stageAuthorizationOutboxEvent(transaction, db, revised.event);
      transaction.update(churchRef, {
        adminCount: nextAdminCount,
        status: CHURCH_STATUS_ACTIVE,
      });
      const auditEvent = createSecurityEventRecord({
        type: "admin_promoted",
        churchId,
        userId: actorUid,
        targetUserId: userId,
        permissionsRevision: revised.membership.permissionsRevision,
      });
      transaction.set(
        db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId),
        auditEvent,
      );
      return { authorizationOutboxEventId: revised.event.eventId, auditEvents: [auditEvent] };
    });
    await dispatchAuthorizationOutboxBestEffort(result.authorizationOutboxEventId);
    logCommittedSecurityEvents(result.auditEvents);
  } else {
    const membership = await getDoc(COLLECTIONS.memberships, membershipId);
    if (!membership) {
      throw httpError(404, "Membership not found");
    }
    if (membership.status !== "active") {
      throw httpError(400, "Only active members can be made admins.");
    }
    assertLegacyPermissionMutationAllowed(membership);
    if (membership.role === "admin") {
      throw httpError(400, "That member is already a church admin.");
    }
    const revised = makeMembershipAuthorizationChange(membership, {
        role: "admin",
        controllerAccess: "full",
        appAccess: "full",
        permissions: await normalizeMembershipPermissionsForChurch({
          permissions: membership.permissions,
          role: "admin", churchId,
        }),
    });
    await setDoc(COLLECTIONS.memberships, membershipId, revised.membership);
    await setDoc(COLLECTIONS.authorizationOutbox, revised.event.eventId, revised.event);
    const memberships = await listMembershipsForChurch(churchId);
    const adminCount = memberships.filter(
      (item) => item.role === "admin" && item.status === "active",
    ).length;
    await setDoc(
      COLLECTIONS.churches,
      churchId,
      {
        adminCount,
        status: CHURCH_STATUS_ACTIVE,
      },
      { merge: true },
    );
    const auditEvent = createSecurityEventRecord({
      type: "admin_promoted",
      churchId,
      userId: actorUid,
      targetUserId: userId,
      permissionsRevision: revised.membership.permissionsRevision,
    });
    await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
    await dispatchAuthorizationOutboxBestEffort(revised.event.eventId);
    logCommittedSecurityEvents([auditEvent]);
  }
};

const updateMemberAccessSettings = async ({
  churchId,
  userId,
  actorUid,
  controllerAccess,
  permissions,
  expectedRole,
  accessRevision,
}) => {
  const appAccess = legacyAppAccessForController(controllerAccess);
  const membershipId = membershipIdFor({ churchId, userId });
  const buildUpdate = async (membership, transaction) => {
    if (membership.status !== "active") throw httpError(400, "Only active members can be updated.");
    assertLegacyPermissionMutationAllowed(membership);
    if (membership.role !== expectedRole) throw memberAccessConflict();
    if (accessRevision && accessRevision !== membershipAccessRevision(membership)) throw memberAccessConflict();
    // Older callers can still save unrelated access. Changing a scope requires
    // the revision they reviewed, rather than an unsafe full-map replacement.
    if (!accessRevision && Object.hasOwn(permissions || {}, "teamScopes")) {
      const requested = normalizeTeamScopes(permissions.teamScopes);
      const current = normalizeTeamScopes(membership.permissions?.teamScopes);
      if (JSON.stringify(Object.entries(requested).sort()) !== JSON.stringify(Object.entries(current).sort())) {
        throw memberAccessConflict();
      }
    }
    if (membership.role === "admin" && controllerAccess !== "full") throw httpError(400, "Admins must keep full access.");
    return { controllerAccess, appAccess, permissions: await normalizeMembershipPermissionsForChurch({
      permissions: mergeMembershipPermissions(membership.permissions, permissions),
      role: membership.role, churchId, transaction,
    }) };
  };
  const db = requireFirestore();
  const preMutationMembership = await getDoc(COLLECTIONS.memberships, membershipId);
  if (!preMutationMembership) throw httpError(404, "Membership not found");
  const preliminaryUpdate = await buildUpdate(preMutationMembership, null);
  const fenceOperation = db && membershipAccessWasReduced(preMutationMembership, preliminaryUpdate)
    ? await restrictiveAuthorizationFences.begin({ kind: "membership", churchId, subjectId: membershipId })
    : null;
  if (db) {
    let transactionResult;
    try {
      transactionResult = await db.runTransaction(async (transaction) => {
      const membershipRef = db
        .collection(COLLECTIONS.memberships)
        .doc(membershipId);
      const membershipSnap = await transaction.get(membershipRef);
      if (!membershipSnap.exists) {
        throw httpError(404, "Membership not found");
      }
      const membershipData = membershipSnap.data();
      const fenceOperationRef = await restrictiveAuthorizationFences.getForTransaction(
        transaction,
        db,
        fenceOperation,
      );
      const update = await buildUpdate(membershipData, transaction);
      const changed =
        normalizeControllerAccess(membershipData.controllerAccess ?? membershipData.appAccess, "view") !== update.controllerAccess ||
        JSON.stringify(normalizeMembershipPermissions(membershipData.permissions, membershipData.role)) !==
          JSON.stringify(update.permissions);
      if (!changed) {
        if (membershipAccessWasReduced(membershipData, update) && !fenceOperation) {
          throw authorizationStateUnavailable();
        }
        transaction.update(membershipRef, update);
        return { permissions: update.permissions, eventId: null, auditEvent: null };
      }
      if (membershipAccessWasReduced(membershipData, update) && !fenceOperation) {
        throw authorizationStateUnavailable();
      }
      const revised = makeMembershipAuthorizationChange(membershipData, update);
      const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
        transaction,
        fenceOperation,
        fenceOperationRef,
        revised.event,
      );
      transaction.update(membershipRef, revised.membership);
      stageAuthorizationOutboxEvent(transaction, db, fencedEvent);
      const auditEvent = createSecurityEventRecord({
        type: "member_access_updated",
        churchId,
        userId: actorUid,
        targetUserId: userId,
        permissionsRevision: revised.membership.permissionsRevision,
        previousAccessRevision: membershipAccessRevision(membershipData),
        resultingAccessRevision: membershipAccessRevision(revised.membership),
        controllerAccess: revised.membership.controllerAccess,
      });
      transaction.set(
        db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId),
        auditEvent,
      );
      return {
        permissions: update.permissions,
        eventId: fencedEvent.eventId,
        auditEvent,
      };
      });
    } catch (error) {
      if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
      throw error;
    }
    if (!transactionResult.eventId && fenceOperation) {
      await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
    }
    await dispatchAuthorizationOutboxBestEffort(transactionResult.eventId);
    logCommittedSecurityEvents(transactionResult.auditEvent ? [transactionResult.auditEvent] : []);
    return {
      permissions: transactionResult.permissions,
      authorizationPropagation: await authorizationPropagationFor(transactionResult.eventId),
    };
  } else {
    const membership = await getDoc(COLLECTIONS.memberships, membershipId);
    if (!membership) {
      throw httpError(404, "Membership not found");
    }
    const revision = membershipAccessRevision(membership);
    const update = await buildUpdate(membership);
    const store = collectionMap[COLLECTIONS.memberships];
    const latest = store.get(membershipId);
    if (!latest || latest.status !== "active" || membershipAccessRevision(latest) !== revision) throw memberAccessConflict();
    const changed =
      normalizeControllerAccess(latest.controllerAccess ?? latest.appAccess, "view") !== update.controllerAccess ||
      JSON.stringify(normalizeMembershipPermissions(latest.permissions, latest.role)) !==
        JSON.stringify(update.permissions);
    let eventId = null;
    let auditEvent = null;
    const nextMembership = changed
      ? makeMembershipAuthorizationChange(latest, update)
      : { membership: { ...latest, ...update } };
    // No await between comparison and commit: mirror Firestore's atomic CAS.
    store.set(membershipId, nextMembership.membership);
    if (changed) {
      await setDoc(
        COLLECTIONS.authorizationOutbox,
        nextMembership.event.eventId,
        nextMembership.event,
      );
      eventId = nextMembership.event.eventId;
      auditEvent = createSecurityEventRecord({
        type: "member_access_updated",
        churchId,
        userId: actorUid,
        targetUserId: userId,
        permissionsRevision: nextMembership.membership.permissionsRevision,
        previousAccessRevision: membershipAccessRevision(latest),
        resultingAccessRevision: membershipAccessRevision(nextMembership.membership),
        controllerAccess: nextMembership.membership.controllerAccess,
      });
      await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
    }
    await dispatchAuthorizationOutboxBestEffort(eventId);
    if (auditEvent) logCommittedSecurityEvents([auditEvent]);
    return {
      permissions: update.permissions,
      authorizationPropagation: await authorizationPropagationFor(eventId),
    };
  }
};

const approveRecoveryRequest = async (recoveryRequest) => {
  const membershipId = membershipIdFor({
    churchId: recoveryRequest.churchId,
    userId: recoveryRequest.requesterUid,
  });
  const db = requireFirestore();
  if (db) {
    const transactionResult = await db.runTransaction(async (transaction) => {
      const requestRef = db
        .collection(COLLECTIONS.adminRecoveryRequests)
        .doc(recoveryRequest.requestId);
      const churchRef = db
        .collection(COLLECTIONS.churches)
        .doc(recoveryRequest.churchId);
      const membershipRef = db
        .collection(COLLECTIONS.memberships)
        .doc(membershipId);
      const requestSnap = await transaction.get(requestRef);
      if (!requestSnap.exists) {
        throw httpError(404, "Recovery request not found");
      }
      const requestData = requestSnap.data();
      if (requestData.status !== "pending") {
        throw httpError(400, "This recovery request is not active");
      }
      if (new Date(requestData.expiresAt).getTime() < Date.now()) {
        transaction.update(requestRef, { status: "expired" });
        return { expired: true };
      }

      const existingMembership = (await transaction.get(membershipRef)).data();
      const churchSnapshot = await transaction.get(churchRef);
      const church = churchSnapshot.exists ? { churchId: churchSnapshot.id, ...churchSnapshot.data() } : null;
      const adminSnapshot = await transaction.get(
        db
          .collection(COLLECTIONS.memberships)
          .where("churchId", "==", recoveryRequest.churchId)
          .where("role", "==", "admin")
          .where("status", "==", "active"),
      );

      const revised = makeRecoveryMembershipAuthorizationChange({
        membership: existingMembership || {},
        actorId: "recovery-link",
        recoveryId: recoveryRequest.requestId,
        church,
        changes: {
        membershipId,
        churchId: recoveryRequest.churchId,
        userId: recoveryRequest.requesterUid,
        role: "admin",
        controllerAccess: "full",
        appAccess: "full",
        permissions: await normalizeMembershipPermissionsForChurch({
          permissions: existingMembership?.permissions, role: "admin",
          churchId: recoveryRequest.churchId, transaction,
        }),
        status: "active",
        createdAt: requestData.createdAt || nowIso(),
        createdByUid: "recovery",
        },
      });
      transaction.set(membershipRef, revised.membership);
      stageAuthorizationOutboxEvent(transaction, db, revised.event);

      const nextAdminCount = adminSnapshot.docs.some(
        (doc) => doc.id === membershipId,
      )
        ? adminSnapshot.size
        : adminSnapshot.size + 1;
      transaction.update(churchRef, {
        adminCount: nextAdminCount,
        status: CHURCH_STATUS_ACTIVE,
      });
      transaction.update(requestRef, {
        status: "approved",
        approvedAt: nowIso(),
        approvedBy: "recovery-link",
      });
      const auditEvent = createSecurityEventRecord({
        type: "admin_recovery_approved",
        churchId: recoveryRequest.churchId,
        userId: recoveryRequest.requesterUid,
        requestId: recoveryRequest.requestId,
        permissionsRevision: revised.membership.permissionsRevision,
      });
      transaction.set(
        db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId),
        auditEvent,
      );
      return {
        expired: false,
        auditEvents: [auditEvent],
        authorizationOutboxEventId: revised.event.eventId,
      };
    });

    if (transactionResult?.expired) {
      throw httpError(400, "This recovery request has expired");
    }
    await dispatchAuthorizationOutboxBestEffort(transactionResult.authorizationOutboxEventId);
    logCommittedSecurityEvents(transactionResult.auditEvents);
  } else {
    const existingMembership = await getDoc(COLLECTIONS.memberships, membershipId);
    const church = await getDoc(COLLECTIONS.churches, recoveryRequest.churchId);
    const revised = makeRecoveryMembershipAuthorizationChange({
      membership: existingMembership || {},
      actorId: "recovery-link",
      recoveryId: recoveryRequest.requestId,
      church,
      changes: {
      membershipId,
      churchId: recoveryRequest.churchId,
      userId: recoveryRequest.requesterUid,
      role: "admin",
      controllerAccess: "full",
      appAccess: "full",
      permissions: await normalizeMembershipPermissionsForChurch({
        permissions: existingMembership?.permissions, role: "admin", churchId: recoveryRequest.churchId,
      }),
      status: "active",
      createdAt: nowIso(),
      createdByUid: "recovery",
      },
    });
    await setDoc(COLLECTIONS.memberships, membershipId, revised.membership);
    await setDoc(COLLECTIONS.authorizationOutbox, revised.event.eventId, revised.event);
    const memberships = await listMembershipsForChurch(
      recoveryRequest.churchId,
    );
    const adminCount = memberships.filter(
      (item) => item.role === "admin" && item.status === "active",
    ).length;
    await setDoc(
      COLLECTIONS.churches,
      recoveryRequest.churchId,
      { adminCount, status: CHURCH_STATUS_ACTIVE },
      { merge: true },
    );
    await setDoc(
      COLLECTIONS.adminRecoveryRequests,
      recoveryRequest.requestId,
      {
        status: "approved",
        approvedAt: nowIso(),
        approvedBy: "recovery-link",
      },
      { merge: true },
    );
    const auditEvent = createSecurityEventRecord({
      type: "admin_recovery_approved",
      churchId: recoveryRequest.churchId,
      userId: recoveryRequest.requesterUid,
      requestId: recoveryRequest.requestId,
      permissionsRevision: revised.membership.permissionsRevision,
    });
    try {
      await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
    } catch (error) {
      // The process-local fallback cannot make recovery and audit atomic. Do
      // not report a committed promotion as failed because its secondary
      // durable audit write failed.
      try {
        logAuthEvent("error", "admin_recovery.audit_write_failed", {
          churchId: recoveryRequest.churchId,
          requestId: recoveryRequest.requestId,
          errorName: error?.name || "Error",
        });
      } catch {
        // Logging is best-effort after the fallback mutation has committed.
      }
    }
    await dispatchAuthorizationOutboxBestEffort(revised.event.eventId);
    logCommittedSecurityEvents([auditEvent]);
  }
};

const supportRecoverAdminMembership = async ({ churchId, userId }) => {
  const membershipId = membershipIdFor({ churchId, userId });
  const db = requireFirestore();
  if (db) {
    const result = await db.runTransaction(async (transaction) => {
      const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
      const membershipRef = db
        .collection(COLLECTIONS.memberships)
        .doc(membershipId);
      const [membershipSnapshot, churchSnapshot] = await Promise.all([
        transaction.get(membershipRef),
        transaction.get(churchRef),
      ]);
      const existingMembership = membershipSnapshot.data();
      const church = churchSnapshot.exists ? { churchId: churchSnapshot.id, ...churchSnapshot.data() } : null;
      const adminSnapshot = await transaction.get(
        db
          .collection(COLLECTIONS.memberships)
          .where("churchId", "==", churchId)
          .where("role", "==", "admin")
          .where("status", "==", "active"),
      );
      const revised = makeRecoveryMembershipAuthorizationChange({
        membership: existingMembership || {},
        actorId: "support-recovery",
        recoveryId: `support:${churchId}:${userId}:${membershipPermissionRevision(existingMembership || {})}`,
        church,
        changes: {
        membershipId,
        churchId,
        userId,
        role: "admin",
        controllerAccess: "full",
        appAccess: "full",
        permissions: await normalizeMembershipPermissionsForChurch({
          permissions: existingMembership?.permissions, role: "admin",
          churchId, transaction,
        }),
        status: "active",
        createdAt: nowIso(),
        createdByUid: "support",
        },
      });
      transaction.set(membershipRef, revised.membership);
      stageAuthorizationOutboxEvent(transaction, db, revised.event);
      const nextAdminCount = adminSnapshot.docs.some(
        (doc) => doc.id === membershipId,
      )
        ? adminSnapshot.size
        : adminSnapshot.size + 1;
      transaction.update(churchRef, {
        adminCount: nextAdminCount,
        status: CHURCH_STATUS_ACTIVE,
      });
      const auditEvent = createSecurityEventRecord({
        type: "admin_recovery_supported",
        churchId,
        userId: "support",
        targetUserId: userId,
        permissionsRevision: revised.membership.permissionsRevision,
      });
      transaction.set(db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId), auditEvent);
      return { eventId: revised.event.eventId, auditEvent };
    });
    await dispatchAuthorizationOutboxBestEffort(result.eventId);
    logCommittedSecurityEvents([result.auditEvent]);
  } else {
    const existingMembership = await getDoc(COLLECTIONS.memberships, membershipId);
    const church = await getDoc(COLLECTIONS.churches, churchId);
    const revised = makeRecoveryMembershipAuthorizationChange({
      membership: existingMembership || {},
      actorId: "support-recovery",
      recoveryId: `support:${churchId}:${userId}:${membershipPermissionRevision(existingMembership || {})}`,
      church,
      changes: {
      membershipId,
      churchId,
      userId,
      role: "admin",
      controllerAccess: "full",
      appAccess: "full",
      permissions: await normalizeMembershipPermissionsForChurch({
        permissions: existingMembership?.permissions, role: "admin", churchId: churchId,
      }),
      status: "active",
      createdAt: nowIso(),
      createdByUid: "support",
      },
    });
    await setDoc(COLLECTIONS.memberships, membershipId, revised.membership);
    await setDoc(COLLECTIONS.authorizationOutbox, revised.event.eventId, revised.event);
    const memberships = await listMembershipsForChurch(churchId);
    const adminCount = memberships.filter(
      (item) => item.role === "admin" && item.status === "active",
    ).length;
    await setDoc(
      COLLECTIONS.churches,
      churchId,
      { adminCount, status: CHURCH_STATUS_ACTIVE },
      { merge: true },
    );
    const auditEvent = createSecurityEventRecord({
      type: "admin_recovery_supported",
      churchId,
      userId: "support",
      targetUserId: userId,
      permissionsRevision: revised.membership.permissionsRevision,
    });
    await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
    await dispatchAuthorizationOutboxBestEffort(revised.event.eventId);
    logCommittedSecurityEvents([auditEvent]);
  }
};

const resolveCookieHumanBootstrap = async (req) => {
  const authSession = req.session?.auth;
  if (!authSession || authSession.sessionKind !== SESSION_KIND_HUMAN) {
    return null;
  }
  if (sessionExpired(authSession)) {
    logAuthEvent("warn", "auth.session.expired", {
      sessionKind: SESSION_KIND_HUMAN,
      hasWorkstationToken: Boolean(parseDeviceTokens(req).workstationToken),
      hasDisplayToken: Boolean(parseDeviceTokens(req).displayToken),
    });
    return null;
  }
  let humanContext;
  try {
    humanContext = await getHumanContext({
      uid: authSession.userId,
      churchId: authSession.churchId,
    });
  } catch (error) {
    if (Number(error?.statusCode) === 401) return null;
    throw error;
  }
  const { user, membership, church } = humanContext;
  const device = authSession.deviceId
    ? await getActiveTrustedHumanDevice({
        userId: user.uid,
        deviceId: authSession.deviceId,
      })
    : null;
  if (authSession.deviceId && !device) {
    return null;
  }
  const profileDisplayName = await resolveHumanProfileDisplayName(user);
  const bootstrap = await buildHumanBootstrap({
    req,
    user,
    church,
    membership,
    device,
    profileDisplayName,
  });
  return bootstrap;
};

const getHumanBootstrap = (req) =>
  memoizeRequestResolution(req, "cookieHuman", () =>
    resolveCookieHumanBootstrap(req),
  );

const resolveBearerHumanBootstrap = async (req) => {
  const presentedCredential = parseHumanApiCredential(req);
  if (!presentedCredential) return null;
  const rawToken = presentedCredential.token;
  const [credential] = await queryDocs(
    COLLECTIONS.humanApiCredentials,
    [{ field: "credentialHash", value: hashValue(rawToken) }],
    { limit: 1 },
  );
  if (!credential || credential.revokedAt) return null;
  if (!humanApiCredentialWithinTtl(credential)) return null;
  if (credential.pendingHandover) {
    if (!credential.parentCredentialId) return null;
    const parent = await getDoc(
      COLLECTIONS.humanApiCredentials,
      credential.parentCredentialId,
    );
    if (
      !parent || parent.revokedAt ||
      parent.pendingReplacementId !== credential.id ||
      Number(new Date(credential.handoverExpiresAt || "").getTime()) <= Date.now() ||
      Number(new Date(parent.pendingReplacementExpiresAt || "").getTime()) <= Date.now() ||
      parent.userId !== credential.userId ||
      parent.churchId !== credential.churchId ||
      (parent.deviceId || null) !== (credential.deviceId || null)
    ) return null;
  }
  let humanContext;
  try {
    humanContext = await getHumanContext({
      uid: credential.userId,
      churchId: credential.churchId || undefined,
    });
  } catch (error) {
    // A confirmed missing identity is invalid authentication. Membership loss
    // and service failures remain distinguishable to REST and SSE callers.
    if (Number(error?.statusCode) === 401) return null;
    throw error;
  }
  const { user, membership, church } = humanContext;
  const device = credential.deviceId
    ? await getActiveTrustedHumanDevice({
        userId: user.uid,
        deviceId: credential.deviceId,
      })
    : null;
  if (credential.deviceId && !device) {
    return null;
  }
  const profileDisplayName = await resolveHumanProfileDisplayName(user);
  Object.defineProperty(req, HUMAN_CREDENTIAL_RESOLUTION, {
    configurable: true,
    enumerable: false,
    value: {
      id: credential.id || humanApiCredentialDocId(rawToken),
      rawToken,
      source: presentedCredential.source,
      credential,
    },
    writable: true,
  });
  return buildHumanBootstrap({
    req,
    user,
    church,
    membership,
    device,
    authorizationCredential: credential,
    profileDisplayName,
    csrfToken: credential.csrfToken || undefined,
  });
};

const getHumanBootstrapFromBearerToken = (req) =>
  memoizeRequestResolution(req, "bearerHuman", () =>
    resolveBearerHumanBootstrap(req),
  );

const resolveHumanBootstrapUncached = async (req) => {
  const cookies = getCookies(req);
  if (cookies[humanApiCredentialCookieName]) {
    return getHumanBootstrapFromBearerToken(req);
  }
  if (parseAuthorizationBearerToken(req)) {
    return getHumanBootstrapFromBearerToken(req);
  }
  return getHumanBootstrap(req);
};

const resolveHumanBootstrap = (req) =>
  memoizeRequestResolution(req, "human", () =>
    resolveHumanBootstrapUncached(req),
  );

const isAuthenticatedSseRequest = (req) =>
  String(req.headers?.accept || "").toLowerCase().includes("text/event-stream");

const recentHumanActivityAt = (req, now) => {
  if (
    isAuthenticatedSseRequest(req) ||
    String(req.originalUrl || req.url || "").split("?")[0] === "/api/auth/me"
  ) return null;
  const activityAt = Number(req.headers?.["x-worshipsync-human-activity"]);
  return Number.isSafeInteger(activityAt) && activityAt > 0 &&
    activityAt <= now && now - activityAt <= 15 * 60 * 1000
    ? activityAt
    : null;
};

const authorizationHttpFailure = (error) => {
  const result = classifyAuthorizationError(error);
  if (result.status === "indeterminate") {
    return {
      statusCode: 503,
      code: "AUTHORIZATION_UNAVAILABLE",
      message: "Could not verify current access. Try again.",
    };
  }
  return {
    statusCode: result.statusCode || Number(error?.statusCode) || 500,
    code: result.reasonCode,
    message: result.kind === "authentication"
      ? "Authentication required."
      : result.kind === "permission"
        ? "Current access is not available."
        : "Could not verify current access. Try again.",
  };
};

const renewHumanApiCredentialActivity = async ({ id, rawToken, now, activityAt }) => {
  const db = requireFirestore();
  const currentTime = Number.isFinite(now) ? now : Date.now();
  if (db) {
    const ref = db.collection(COLLECTIONS.humanApiCredentials).doc(id);
    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return { status: "denied" };
      const credential = { id: snapshot.id, ...snapshot.data() };
      if (
        credential.revokedAt ||
        credential.credentialHash !== hashValue(rawToken)
      ) return { status: "denied" };
      const next = nextHumanCredentialActivity(credential, {
        now: currentTime,
        activityAt,
        idleTtlMs: SESSION_IDLE_TTL_MS,
        absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
        renewalIntervalMs: HUMAN_CREDENTIAL_ACTIVITY_RENEWAL_INTERVAL_MS,
      });
      if (!next.lifetime.valid) return { status: "denied" };
      if (!next.shouldWrite) return { status: "valid", credential, renewed: false };
      const revised = makeApplicationCredentialLifetimeChange(credential, {
        lastActivityAt: next.lastActivityAt,
      }, new Date(currentTime).toISOString());
      const { id: _documentId, ...credentialData } = revised.credential;
      transaction.update(ref, credentialData);
      stageAuthorizationOutboxEvent(transaction, db, revised.event);
      const auditEvent = createSecurityEventRecord({
        type: "human_credential_authorization_renewed",
        churchId: credential.churchId,
        userId: credential.userId,
        applicationCredentialId: revised.credential.applicationCredentialId,
        previousLifetimeRevision: Number.isSafeInteger(credential.lifetimeRevision) ? credential.lifetimeRevision : 1,
        lifetimeRevision: revised.credential.lifetimeRevision,
      });
      transaction.create(db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId), auditEvent);
      return {
        status: "valid",
        credential: revised.credential,
        renewed: true,
        eventId: revised.event.eventId,
        auditEvent,
      };
    });
    if (result.eventId) {
      void dispatchAuthorizationOutboxBestEffort(result.eventId);
      logCommittedSecurityEvents([result.auditEvent]);
    }
    return result;
  }

  const record = collectionMap[COLLECTIONS.humanApiCredentials].get(id);
  if (!record || record.revokedAt || record.credentialHash !== hashValue(rawToken)) {
    return { status: "denied" };
  }
  const next = nextHumanCredentialActivity(record, {
    now: currentTime,
    activityAt,
    idleTtlMs: SESSION_IDLE_TTL_MS,
    absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
    renewalIntervalMs: HUMAN_CREDENTIAL_ACTIVITY_RENEWAL_INTERVAL_MS,
  });
  if (!next.lifetime.valid) return { status: "denied" };
  if (!next.shouldWrite) return { status: "valid", credential: record, renewed: false };
  const revised = makeApplicationCredentialLifetimeChange(record, {
    lastActivityAt: next.lastActivityAt,
  }, new Date(currentTime).toISOString());
  const { id: _documentId, ...credentialData } = revised.credential;
  const updated = { ...credentialData };
  collectionMap[COLLECTIONS.humanApiCredentials].set(id, updated);
  collectionMap[COLLECTIONS.authorizationOutbox].set(revised.event.eventId, revised.event);
  const auditEvent = createSecurityEventRecord({
    type: "human_credential_authorization_renewed",
    churchId: record.churchId,
    userId: record.userId,
    applicationCredentialId: revised.credential.applicationCredentialId,
    previousLifetimeRevision: Number.isSafeInteger(record.lifetimeRevision) ? record.lifetimeRevision : 1,
    lifetimeRevision: revised.credential.lifetimeRevision,
  });
  collectionMap[COLLECTIONS.securityEvents].set(auditEvent.eventId, auditEvent);
  logCommittedSecurityEvents([auditEvent]);
  void dispatchAuthorizationOutboxBestEffort(revised.event.eventId);
  return {
    status: "valid",
    credential: revised.credential,
    renewed: true,
    eventId: revised.event.eventId,
    auditEvent,
  };
};

/**
 * HTTP lifecycle boundary for legacy session migration and explicit activity
 * renewal. Credential/principal resolution itself remains response agnostic,
 * which makes the same resolver safe for SSE revalidation and internal checks.
 */
export const createHumanCredentialHttpLifecycle = ({ clock = Date.now } = {}) =>
  async (req, res, next) => {
    const presentedCredential = parseHumanApiCredential(req);
    const authSession = req.session?.auth;
    const hasLegacyHumanSession =
      !presentedCredential && authSession?.sessionKind === SESSION_KIND_HUMAN;
    if (!presentedCredential && !hasLegacyHumanSession) return next();

    let bootstrap;
    try {
      bootstrap = await resolveHumanBootstrap(req);
    } catch (error) {
      const failure = authorizationHttpFailure(error);
      if (hasLegacyHumanSession && failure.statusCode === 401) {
        await destroySession(req);
      }
      return res.status(failure.statusCode).json({
        error: failure.message,
        code: failure.code,
      });
    }

    if (!bootstrap || bootstrap.sessionKind !== SESSION_KIND_HUMAN) {
      // A null bootstrap from a legacy human session is a confirmed invalid
      // identity, revoked device, or expired session. Infrastructure failures
      // throw above and must leave the session intact for recovery.
      if (hasLegacyHumanSession) await destroySession(req);
      return next();
    }

    const currentTime = clock();
    if (hasLegacyHumanSession) {
      const isAuthCreationOrLogout = /^\/api\/auth\/(?:session|desktop\/exchange|email-code\/verify|email-code\/resend|logout)/.test(
        String(req.originalUrl || req.url || "").split("?")[0],
      );
      if (
        !isAuthCreationOrLogout &&
        !authSession.humanApiCredentialIssuedAt &&
        !res.headersSent
      ) {
        const createdAt = new Date(authSession.issuedAt).toISOString();
        const sessionCookieExpiryMs = new Date(req.session?.cookie?.expires || "").getTime();
        const lastActivityAt = Number.isFinite(sessionCookieExpiryMs)
          ? new Date(Math.max(authSession.issuedAt, sessionCookieExpiryMs - SESSION_IDLE_TTL_MS)).toISOString()
          : createdAt;
        const legacyCredential = { createdAt, lastActivityAt };
        const lifetime = humanApiCredentialLifetime(legacyCredential, currentTime);
        if (lifetime.valid) {
          const token = await issueHumanApiCredential({
            req,
            userId: bootstrap.user.uid,
            churchId: bootstrap.churchId,
            deviceId: bootstrap.device?.deviceId || null,
            createdAt,
            lastActivityAt,
          });
          if (token) {
            const credentialId = humanApiCredentialDocId(token);
            const issuedCredential = await getDoc(COLLECTIONS.humanApiCredentials, credentialId);
            if (issuedCredential) {
              req[HUMAN_CREDENTIAL_RESOLUTION] = {
                id: credentialId,
                rawToken: token,
                source: "cookie",
                credential: issuedCredential,
              };
            }
            const maxAge = getHumanCredentialCookieMaxAge(
              { ...legacyCredential },
              {
                now: currentTime,
                idleTtlMs: SESSION_IDLE_TTL_MS,
                absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
              },
            );
            setHumanApiCredentialCookie(res, token, maxAge);
            authSession.humanApiCredentialIssuedAt = nowIso();
          }
        }
      }
      return next();
    }

    const activityAt = recentHumanActivityAt(req, currentTime);
    let resolution = req[HUMAN_CREDENTIAL_RESOLUTION];
    if (!resolution) return next();
    if (resolution.credential?.pendingHandover) {
      let confirmed;
      try {
        confirmed = await confirmHumanCredentialHandover({
          childId: resolution.id,
          childToken: resolution.rawToken,
          now: currentTime,
        });
      } catch (error) {
        const failure = authorizationHttpFailure(error);
        return res.status(failure.statusCode).json({
          error: failure.message,
          code: failure.code,
        });
      }
      if (confirmed.status !== "confirmed") {
        return res.status(401).json({
          error: "Authentication required.",
          code: "AUTHENTICATION_REQUIRED",
        });
      }
      resolution = {
        ...resolution,
        credential: confirmed.credential,
      };
      req[HUMAN_CREDENTIAL_RESOLUTION] = resolution;
    }
    if (!activityAt) return next();
    const potentialRenewal = nextHumanCredentialActivity(resolution.credential, {
      now: currentTime,
      activityAt,
      idleTtlMs: SESSION_IDLE_TTL_MS,
      absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
      renewalIntervalMs: HUMAN_CREDENTIAL_ACTIVITY_RENEWAL_INTERVAL_MS,
    });
    if (!potentialRenewal.lifetime.valid) {
      return res.status(401).json({
        error: "Authentication required.",
        code: "AUTHENTICATION_REQUIRED",
      });
    }
    if (!potentialRenewal.shouldWrite) return next();
    let activity;
    try {
      activity = await renewHumanApiCredentialActivity({
        ...resolution,
        now: currentTime,
        activityAt,
      });
    } catch (error) {
      const failure = authorizationHttpFailure(error);
      return res.status(failure.statusCode).json({
        error: failure.message,
        code: failure.code,
      });
    }
    if (activity.status !== "valid") {
      return res.status(401).json({
        error: "Authentication required.",
        code: "AUTHENTICATION_REQUIRED",
      });
    }
    if (activity.renewed && resolution.source === "cookie" && !res.headersSent) {
      const maxAge = getHumanCredentialCookieMaxAge(activity.credential, {
        now: currentTime,
        idleTtlMs: SESSION_IDLE_TTL_MS,
        absoluteTtlMs: SESSION_ABSOLUTE_TTL_MS,
      });
      setHumanApiCredentialCookie(res, resolution.rawToken, maxAge);
    }
    return next();
  };

const resolveWorkstationFromSession = async (req) => {
  const authSession = req.session?.auth;
  if (!authSession || authSession.sessionKind !== SESSION_KIND_WORKSTATION) {
    return null;
  }
  if (sessionExpired(authSession)) {
    logAuthEvent("warn", "auth.session.expired", {
      sessionKind: SESSION_KIND_WORKSTATION,
      hasWorkstationToken: Boolean(parseDeviceTokens(req).workstationToken),
      hasDisplayToken: Boolean(parseDeviceTokens(req).displayToken),
    });
    await destroySession(req);
    return null;
  }
  const workstation = await getDoc(
    COLLECTIONS.workstationDevices,
    authSession.deviceId,
  );
  if (!workstation || workstation.revokedAt || workstation.status !== "active") {
    return null;
  }
  const church = await getChurchById(
    authSession.churchId || workstation.churchId,
  );
  if (!church) return null;
  return {
    church,
    workstation: { deviceId: workstation.id, ...workstation },
  };
};

const getWorkstationBootstrap = async (req, token) => {
  const sessionResolved = await resolveWorkstationFromSession(req);
  if (sessionResolved) {
    return buildWorkstationBootstrap({
      req,
      church: sessionResolved.church,
      workstation: sessionResolved.workstation,
    });
  }
  if (!token) return null;
  const [workstation] = await queryDocs(
    COLLECTIONS.workstationDevices,
    [{ field: "credentialHash", value: hashValue(token) }],
    { limit: 1 },
  );
  if (!workstation || workstation.revokedAt || workstation.status !== "active") {
    return null;
  }
  const church = await getChurchById(workstation.churchId);
  if (!church) return null;
  logAuthEvent("warn", "auth.workstation_token_fallback", {
    hadSession: Boolean(req.session?.auth),
    sessionKind: req.session?.auth?.sessionKind || null,
  });
  return establishWorkstationSession({
    req,
    church,
    workstation: { deviceId: workstation.id, ...workstation },
  });
};

const getDisplayBootstrap = async (req, token) => {
  if (!token) return null;
  const [display] = await queryDocs(
    COLLECTIONS.displayDevices,
    [{ field: "credentialHash", value: hashValue(token) }],
    { limit: 1 },
  );
  if (!display || display.revokedAt || display.status !== "active") {
    return null;
  }
  const church = await getChurchById(display.churchId);
  if (!church) return null;
  return buildDisplayBootstrap({
    church,
    display: { deviceId: display.id, ...display },
  });
};

const requireHumanSession = async (req) => {
  const bootstrap = await resolveHumanBootstrap(req);
  if (!bootstrap || bootstrap.sessionKind !== SESSION_KIND_HUMAN) {
    throw httpError(401, "Authentication required");
  }
  return bootstrap;
};

const requireAdminSession = async (req, churchId) => {
  const bootstrap = await requireHumanSession(req);
  if (bootstrap.role !== "admin" || bootstrap.churchId !== churchId) {
    throw httpError(403, "Admin access required");
  }
  return bootstrap;
};

const hasTeamsViewPermission = (bootstrap) => {
  const teamsPermission = bootstrap.permissions?.teams || "none";
  return (
    bootstrap.role === "admin" ||
    teamsPermission === "view" ||
    teamsPermission === "edit" ||
    hasAnyTeamScope(bootstrap.permissions)
  );
};

export const requireTeamsViewSession = async (req, churchId) => {
  const bootstrap = await resolveRequestBootstrap(req);
  if (
    !bootstrap ||
    (bootstrap.sessionKind !== SESSION_KIND_HUMAN &&
      bootstrap.sessionKind !== SESSION_KIND_WORKSTATION)
  ) {
    throw httpError(401, "Authentication required");
  }
  // Humans with Teams view/edit or a current team scope, or booth workstations
  // (serviceWorkspaceAccess → teams view + services edit). Default
  // workstations stay out — roster endpoints carry member PII.
  if (bootstrap.churchId !== churchId || !hasTeamsViewPermission(bootstrap)) {
    throw httpError(403, "Teams access required");
  }
  if (
    bootstrap.sessionKind === SESSION_KIND_WORKSTATION &&
    !hasWorkstationServiceWorkspaceAccess(bootstrap)
  ) {
    throw httpError(403, "Teams access required");
  }
  markAuthorizationEstablished(req, "teams", churchId);
  return bootstrap;
};

// Full-document church-wide reads must not inherit selected-team access.
export const requireBroadTeamsViewSession = async (req, churchId) => {
  const bootstrap = await requireTeamsViewSession(req, churchId);
  if (
    bootstrap.role !== "admin" &&
    bootstrap.permissions?.teams !== "edit"
  ) {
    throw httpError(403, "Teams access required");
  }
  return bootstrap;
};

// Services access is independent of Teams access. This guard permits plan
// content, while roster and schedule endpoints continue to use Teams guards.
export const requireServicesViewSession = async (req, churchId) => {
  const bootstrap = await resolveRequestBootstrap(req);
  if (
    !bootstrap ||
    (bootstrap.sessionKind !== SESSION_KIND_HUMAN &&
      bootstrap.sessionKind !== SESSION_KIND_WORKSTATION)
  ) {
    throw httpError(401, "Authentication required");
  }
  const servicesPermission = bootstrap.permissions?.services || "none";
  if (
    bootstrap.churchId !== churchId ||
    (bootstrap.role !== "admin" &&
      servicesPermission !== "view" &&
      servicesPermission !== "edit")
  ) {
    throw httpError(403, "Services access required");
  }
  markAuthorizationEstablished(req, "services", churchId);
  return bootstrap;
};

export const requireServicesWorkspaceViewSession = async (req, churchId) => {
  const bootstrap = await requireServicesViewSession(req, churchId);
  if (
    bootstrap.sessionKind === SESSION_KIND_WORKSTATION &&
    !hasWorkstationServiceWorkspaceAccess(bootstrap)
  ) {
    throw httpError(403, "Services access required");
  }
  return bootstrap;
};

// Service Plan content is church-wide; team scopes do not authorize it.
export const requireServicePlansViewSession = async (req, churchId) =>
  requireServicesViewSession(req, churchId);

const requireTeamsEditSession = async (req, churchId) => {
  const bootstrap = await requireHumanSession(req);
  if (
    bootstrap.churchId !== churchId ||
    (bootstrap.role !== "admin" && bootstrap.permissions?.teams !== "edit")
  ) {
    throw httpError(403, "Teams edit access required");
  }
  return bootstrap;
};

const requireServicesEditSession = async (req, churchId) => {
  const bootstrap = await resolveRequestBootstrap(req);
  if (
    !bootstrap ||
    (bootstrap.sessionKind !== SESSION_KIND_HUMAN &&
      bootstrap.sessionKind !== SESSION_KIND_WORKSTATION)
  ) {
    throw httpError(401, "Authentication required");
  }
  if (
    bootstrap.churchId !== churchId ||
    (bootstrap.role !== "admin" &&
      bootstrap.permissions?.services !== "edit")
  ) {
    throw httpError(403, "Services edit access required");
  }
  // Workstations only get Services edit via the booth grant, never via
  // appAccess alone.
  if (
    bootstrap.sessionKind === SESSION_KIND_WORKSTATION &&
    !hasWorkstationServiceWorkspaceAccess(bootstrap)
  ) {
    throw httpError(403, "Services edit access required");
  }
  return bootstrap;
};

export const requireTeamsEditForTeamSession = async (req, churchId, teamId) => {
  const bootstrap = await requireHumanSession(req);
  if (bootstrap.churchId !== churchId) {
    throw httpError(403, "Teams edit access required");
  }

  if (
    bootstrap.role === "admin" ||
    bootstrap.permissions?.teams === "edit"
  ) {
    return bootstrap;
  }

  if (!hasTeamScope(bootstrap.permissions, teamId, "edit")) {
    throw httpError(403, "Teams edit access required");
  }

  const team = await getDoc(COLLECTIONS.teams, teamId);
  if (!team || team.churchId !== churchId || team.archivedAt) {
    throw httpError(403, "Teams edit access required");
  }

  return bootstrap;
};

export const requireTeamsEditForTeamActor = async ({ actorUid, churchId, teamId }) => {
  const uid = String(actorUid || "").trim();
  if (!uid || !churchId) throw httpError(403, "Teams edit access required");
  const { user, membership, church } = await getHumanContext({ uid, churchId });
  const permissions = normalizeMembershipPermissions(membership.permissions, membership.role);
  const actor = { user, church, churchId, role: membership.role, permissions };
  if (membership.role === "admin" || permissions.teams === "edit") return actor;
  if (!teamId || !hasTeamScope(permissions, teamId, "edit")) {
    throw httpError(403, "Teams edit access required");
  }
  const team = await getDoc(COLLECTIONS.teams, teamId);
  if (!team || team.churchId !== churchId || team.archivedAt) {
    throw httpError(403, "Teams edit access required");
  }
  return actor;
};

export const authorizeScheduleInitialSmsActor = async ({ actorUid, churchId, scheduleId }) => {
  const schedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
  if (!schedule || schedule.churchId !== churchId) throw httpError(404, "Schedule not found.");
  const admin = await requireTeamsEditForTeamActor({ actorUid, churchId, teamId: schedule.teamId });
  const scoped = admin.role !== "admin" && admin.permissions?.teams !== "edit";
  if (scoped) {
    const positionIds = new Set(Object.values(schedule.assignments || {}).flatMap((cells) =>
      Object.keys(cells || {}).map((key) => String(key).split("::")[0]),
    ));
    for (const positionId of positionIds) {
      const position = await getDoc(COLLECTIONS.teamPositions, positionId);
      if (!position || position.churchId !== churchId || position.teamId !== schedule.teamId) {
        throw httpError(403, "This schedule has inconsistent Team ownership. Ask a church administrator to review it.");
      }
    }
  }
  return { admin, scoped, schedule: { scheduleId, ...schedule } };
};

/**
 * Day-level mic chips on Current Service Workspace (and schedule grids).
 * Humans need Teams edit for the owning team. Booth workstations may write
 * this one nested map without full Teams edit.
 */
const requireScheduleMicrophoneEditSession = async (req, churchId, teamId) => {
  const bootstrap = await resolveRequestBootstrap(req);
  if (
    !bootstrap ||
    (bootstrap.sessionKind !== SESSION_KIND_HUMAN &&
      bootstrap.sessionKind !== SESSION_KIND_WORKSTATION)
  ) {
    throw httpError(401, "Authentication required");
  }
  if (bootstrap.churchId !== churchId) {
    throw httpError(403, "Teams edit access required");
  }
  if (bootstrap.sessionKind === SESSION_KIND_WORKSTATION) {
    if (!hasWorkstationServiceWorkspaceAccess(bootstrap)) {
      throw httpError(403, "Teams edit access required");
    }
    return bootstrap;
  }
  if (
    bootstrap.role !== "admin" &&
    bootstrap.permissions?.teams !== "edit" &&
    !hasTeamScope(bootstrap.permissions, teamId, "edit")
  ) {
    throw httpError(403, "Teams edit access required");
  }
  return bootstrap;
};

const requireRealtimeDatabase = () => {
  if (!firebaseRuntime?.rtdb) {
    throw httpError(503, "Realtime Database is not configured on the server.");
  }
  return firebaseRuntime.rtdb;
};

const resolveAuthenticatedWorkstation = async (req) => {
  const fromSession = await resolveWorkstationFromSession(req);
  if (fromSession) {
    return fromSession.workstation;
  }
  const { workstationToken } = parseDeviceTokens(req);
  if (!workstationToken) {
    throw httpError(401, "Workstation authentication required");
  }
  const [workstation] = await queryDocs(
    COLLECTIONS.workstationDevices,
    [{ field: "credentialHash", value: hashValue(workstationToken) }],
    { limit: 1 },
  );
  if (!workstation || workstation.revokedAt) {
    throw httpError(401, "Workstation authentication required");
  }
  return { deviceId: workstation.id, ...workstation };
};

/**
 * True when server tests may seed human API credentials into the in-memory Maps.
 * Refuses Firestore-backed mode so automated tests never write auth docs to a real project.
 */
export const canSeedHumanBearerAuthForServerTests = () =>
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT === "1" &&
  !authRuntimeInfo.hasFirestore;

/**
 * Seeds churches/users/memberships in the dev in-memory store and issues a human API token.
 * Only for server/humanApiBearerAuth.test.js (set WORSHIPSYNC_SERVER_TEST_SUPPORT=1 before importing authService).
 */
export const seedActiveHumanBearerForServerTests = async ({
  req,
  userId,
  email,
  churchId,
  deviceId = null,
  churchName = "Human bearer test church",
  role = "admin",
  appAccess = "full",
  controllerAccess,
  permissions,
}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedActiveHumanBearerForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "seedActiveHumanBearerForServerTests refuses to run while Firestore is configured",
    );
  }
  const normalizedEmail = normalizeEmail(email);
  const membershipId = membershipIdFor({ churchId, userId });
  const church = {
    churchId,
    name: churchName,
    status: CHURCH_STATUS_ACTIVE,
    adminCount: 1,
    recoveryEmail: normalizedEmail,
    contentDatabaseKey: `rtdb_${churchId}`,
    firebaseNamespace: churchId,
    cloudinaryUploadPreset: "bpqu4ma5",
    createdAt: nowIso(),
    createdByUid: userId,
  };
  await setDoc(COLLECTIONS.churches, churchId, church);
  await setDoc(
    COLLECTIONS.memberships,
    membershipId,
    {
      membershipId,
      churchId,
      userId,
      role,
      controllerAccess: normalizeControllerAccess(controllerAccess ?? appAccess),
      appAccess: legacyAppAccessForController(normalizeControllerAccess(controllerAccess ?? appAccess)),
      permissions: normalizeMembershipPermissions(permissions, role),
      status: "active",
      createdAt: nowIso(),
      createdByUid: userId,
    },
    { merge: false },
  );
  await setDoc(
    COLLECTIONS.users,
    userId,
    {
      uid: userId,
      email: normalizedEmail,
      primaryEmail: normalizedEmail,
      normalizedEmail,
      displayName: "Human bearer test user",
      linkedMethods: ["password"],
      createdAt: nowIso(),
      lastLoginAt: nowIso(),
      migrationSource: "server-test",
    },
    { merge: false },
  );
  if (deviceId) {
    await setDoc(COLLECTIONS.trustedHumanDevices, deviceId, {
      userId,
      deviceFingerprintHash: `fingerprint_${deviceId}`,
      label: "Server test device",
      createdAt: nowIso(),
      lastSeenAt: nowIso(),
      revokedAt: null,
    });
  }
  const humanApiToken = await issueHumanApiCredential({
    req,
    userId,
    churchId,
    deviceId,
  });
  return { humanApiToken, churchId, membershipId, userId, deviceId };
};

/** Test-only RTDB stand-in for legacy schedule requirement fallback coverage. */
export const seedChurchServiceTimesForServerTests = ({
  churchId,
  services,
}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedChurchServiceTimesForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasRealtimeDatabase) {
    throw new Error(
      "seedChurchServiceTimesForServerTests refuses to run while Realtime Database is configured",
    );
  }
  memoryState.churchServiceTimes.set(
    String(churchId || "").trim(),
    JSON.parse(JSON.stringify(Array.isArray(services) ? services : [])),
  );
};

/**
 * Seeds a pending invite (+ church if missing) for invite preview/accept tests.
 * Only when WORSHIPSYNC_SERVER_TEST_SUPPORT=1 and Firestore is not configured.
 */
export const seedPendingInviteForServerTests = async ({
  churchId = "church_invite_seed_test",
  churchName = "Invite seed test church",
  email = "invitee@example.com",
  token = `invite-seed-${crypto.randomUUID()}`,
  role = "member",
  appAccess = "view",
  controllerAccess,
  inviteId = createId("invite"),
  memberId = "",
  expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString(),
  createdByUid = "user_invite_seed",
  permissions,
  status = "pending",
  acceptedAt = null,
} = {}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedPendingInviteForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "seedPendingInviteForServerTests refuses to run while Firestore is configured",
    );
  }
  const normalizedEmail = normalizeEmail(email);
  const existingChurch = await getDoc(COLLECTIONS.churches, churchId);
  if (!existingChurch) {
    await setDoc(
      COLLECTIONS.churches,
      churchId,
      {
        churchId,
        name: churchName,
        status: CHURCH_STATUS_ACTIVE,
        adminCount: 1,
        recoveryEmail: normalizedEmail,
        contentDatabaseKey: `rtdb_${churchId}`,
        firebaseNamespace: churchId,
        cloudinaryUploadPreset: "bpqu4ma5",
        createdAt: nowIso(),
        createdByUid,
      },
      { merge: false },
    );
  }
  const invite = {
    inviteId,
    churchId,
    ...(memberId ? { memberId } : {}),
    email: normalizedEmail,
    role,
    controllerAccess: normalizeControllerAccess(controllerAccess ?? appAccess),
    appAccess: legacyAppAccessForController(normalizeControllerAccess(controllerAccess ?? appAccess)),
    permissions: normalizeMembershipPermissions(permissions, role),
    status,
    tokenHash: hashValue(token),
    expiresAt,
    createdAt: nowIso(),
    acceptedAt,
    createdByUid,
  };
  await setDoc(COLLECTIONS.invites, inviteId, invite, { merge: false });
  return { inviteId, token, churchId, email: normalizedEmail, churchName };
};

export const seedRosterMemberForServerTests = async ({
  memberId = createId("member"),
  churchId = "church_roster_seed_test",
  userId = "",
  phoneNumber = "",
  invitedAt,
} = {}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedRosterMemberForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "seedRosterMemberForServerTests refuses to run while Firestore is configured",
    );
  }
  const member = {
    memberId,
    churchId,
    userId,
    ...(phoneNumber ? { phoneNumber } : {}),
    ...(invitedAt ? { invitedAt } : {}),
  };
  await setDoc(COLLECTIONS.teamRosterMembers, memberId, member, {
    merge: false,
  });
  return member;
};

export const getRosterMemberForServerTests = async (memberId) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "getRosterMemberForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  return getDoc(COLLECTIONS.teamRosterMembers, memberId);
};

export const getSmsConsentForServerTests = async (churchId, phoneNumber) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "getSmsConsentForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "getSmsConsentForServerTests refuses to run while Firestore is configured",
    );
  }
  return getDoc(
    COLLECTIONS.smsConsents,
    smsConsentIdForChurchPhone(churchId, String(phoneNumber || "").trim()),
  );
};

export const seedSmsConsentForServerTests = async ({
  churchId,
  phoneNumber,
  status = "opted_in",
  optedOutAt = null,
} = {}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedSmsConsentForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "seedSmsConsentForServerTests refuses to run while Firestore is configured",
    );
  }
  const normalizedPhone = normalizeUsPhoneNumber(phoneNumber);
  const consentId = smsConsentIdForChurchPhone(churchId, normalizedPhone);
  if (!consentId)
    throw new Error(
      "seedSmsConsentForServerTests requires churchId and phoneNumber",
    );
  const record = {
    consentId,
    churchId,
    phoneNumber: normalizedPhone,
    phoneHash: hashValue(normalizedPhone),
    status,
    ...(optedOutAt ? { optedOutAt } : {}),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  await setDoc(COLLECTIONS.smsConsents, consentId, record, { merge: false });
  return record;
};

export const seedLegacySmsConsentForServerTests = async ({
  phoneNumber,
  status = "opted_in",
} = {}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedLegacySmsConsentForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "seedLegacySmsConsentForServerTests refuses to run while Firestore is configured",
    );
  }
  const normalizedPhone = normalizeUsPhoneNumber(phoneNumber);
  const consentId = smsConsentIdForLegacyPhone(normalizedPhone);
  const record = {
    consentId,
    phoneNumber: normalizedPhone,
    phoneHash: hashValue(normalizedPhone),
    status,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  await setDoc(COLLECTIONS.smsConsents, consentId, record, { merge: false });
  return record;
};

/**
 * Seeds an email code challenge in the dev in-memory store for getEmailCodeHint tests.
 * Only when WORSHIPSYNC_SERVER_TEST_SUPPORT=1 and Firestore is not configured.
 */
export const seedEmailCodeChallengeForServerTests = async ({
  pendingAuthId = createId("pending"),
  userId = "user_email_code_hint_test",
  email = "operator@example.com",
  primaryEmail,
  churchId = "church_email_code_hint_test",
  expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  lockedAt = null,
  includeUser = true,
} = {}) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "seedEmailCodeChallengeForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "seedEmailCodeChallengeForServerTests refuses to run while Firestore is configured",
    );
  }
  const normalizedEmail = normalizeEmail(email);
  const resolvedPrimaryEmail = normalizeEmail(primaryEmail || email);
  const membershipId = membershipIdFor({ churchId, userId });

  if (includeUser) {
    await setDoc(
      COLLECTIONS.users,
      userId,
      {
        uid: userId,
        email: normalizedEmail,
        primaryEmail: resolvedPrimaryEmail,
        normalizedEmail,
        displayName: "Email code hint test user",
        linkedMethods: ["password"],
        createdAt: nowIso(),
        lastLoginAt: nowIso(),
        migrationSource: "server-test",
      },
      { merge: false },
    );
  }

  await setDoc(
    COLLECTIONS.emailCodeChallenges,
    pendingAuthId,
    {
      userId,
      churchId,
      membershipId,
      fingerprintHash: "test-fingerprint",
      deviceLabel: "",
      platformType: "",
      codeHash: hashValue("123456"),
      failedAttempts: lockedAt ? EMAIL_CODE_MAX_ATTEMPTS : 0,
      lockedAt,
      lastFailedAt: lockedAt ? nowIso() : null,
      createdAt: nowIso(),
      expiresAt,
    },
    { merge: false },
  );

  const user = includeUser
    ? { email: normalizedEmail, primaryEmail: resolvedPrimaryEmail }
    : null;

  return {
    pendingAuthId,
    verificationEmail: user ? resolveVerificationEmail(user) : null,
  };
};

// --- Team intake submission digest ----------------------------------------
// New submissions are coalesced into one email per form so a burst of responses
// (a freshly-shared form) doesn't spam editors. The throttle is a per-form timer
// keyed by formId; a `pendingDigestSince` marker persisted on the form doc is
// recovered at startup and by a bounded periodic query. Per-recipient delivery
// records allow transient provider failures to retry without repeating sends
// already accepted by the provider.
const INTAKE_DIGEST_WINDOW_MS =
  Number(process.env.AUTH_INTAKE_DIGEST_WINDOW_MS) || 20 * 60 * 1000;
const INTAKE_DIGEST_RECOVERY_INTERVAL_MS = 60 * 1000;
const INTAKE_DIGEST_RECOVERY_BATCH_LIMIT = 100;
const INTAKE_DIGEST_MAX_ATTEMPTS = 3;
const INTAKE_DIGEST_LEASE_MS = 5 * 60 * 1000;
const INTAKE_DIGEST_PROVIDER_TIMEOUT_MS = 4 * 60 * 1000;
const INTAKE_DIGEST_SUBMISSION_PAGE_SIZE = 500;
const intakeDigestTimers = new Map();
const intakeDigestInFlight = new Set();
let intakeNotifyRecipientsForServerTests = null;
let intakeDigestProviderTimeoutForServerTests = null;
let intakeDigestSchedulingFailureForServerTests = false;
let intakeDigestRecoveryTimer = null;
let intakeDigestRecoveryInFlight = false;
let intakeDigestRecoveryCursor = null;

/**
 * Add a submission to the current durable batch, or to the follow-up batch if
 * another process has claimed the current one. Called from the submission's
 * Firestore transaction so the submission and its notification work commit
 * together.
 */
const prepareIntakeSubmissionBatch = (form, submission) => {
  const claimed = Boolean(
    form.pendingDigestBatchClosed || form.pendingDigestClaim?.queryStarted,
  );
  const batchIdField = claimed
    ? "pendingDigestNextBatchId"
    : "pendingDigestBatchId";
  const sinceField = claimed ? "pendingDigestNextSince" : "pendingDigestSince";
  const legacyBatch = Boolean(
    (form.pendingDigestClaim?.legacy ||
      (!form.pendingDigestClaim &&
        form.pendingDigestSince &&
        !form.pendingDigestBatchId)) &&
    !claimed,
  );
  const batchId =
    form[batchIdField] ||
    (!claimed ? form.pendingDigestClaim?.batchId : null) ||
    (!claimed ? form.pendingDigestSince : null) ||
    createId("intakeDigest");
  const since = form[sinceField] || submission.submittedAt;
  const batchUpdates = {
    [batchIdField]: batchId,
    [sinceField]: since,
    ...(!claimed && legacyBatch ? { pendingDigestLegacy: true } : {}),
    ...(claimed && !form.pendingDigestNextAttempts
      ? { pendingDigestNextAttempts: {} }
      : {}),
  };
  return {
    batchUpdates,
    taggedSubmission: { ...submission, digestBatchId: batchId },
  };
};

const appendIntakeSubmissionToTransaction = ({
  transaction,
  formRef,
  formSnapshot,
  submissionRef,
  submission,
}) => {
  const { batchUpdates, taggedSubmission } = prepareIntakeSubmissionBatch(
    formSnapshot.data(),
    submission,
  );
  transaction.set(submissionRef, taggedSubmission, { merge: false });
  transaction.update(formRef, batchUpdates);
  return taggedSubmission;
};

const persistTeamIntakeSubmission = async (submission) => {
  const db = requireFirestore();
  if (!db) {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, submission.formId);
    if (!form) throw httpError(404, "Form not found.");
    const { batchUpdates, taggedSubmission } = prepareIntakeSubmissionBatch(
      form,
      submission,
    );
    const updatedForm = {
      ...form,
      ...batchUpdates,
    };
    collectionMap[COLLECTIONS.teamIntakeForms].set(
      submission.formId,
      updatedForm,
    );
    collectionMap[COLLECTIONS.teamIntakeSubmissions].set(
      submission.submissionId,
      taggedSubmission,
    );
    return taggedSubmission;
  }
  return db.runTransaction(async (transaction) => {
    const formRef = db
      .collection(COLLECTIONS.teamIntakeForms)
      .doc(submission.formId);
    const submissionRef = db
      .collection(COLLECTIONS.teamIntakeSubmissions)
      .doc(submission.submissionId);
    const formSnapshot = await transaction.get(formRef);
    if (!formSnapshot.exists) throw httpError(404, "Form not found.");
    return appendIntakeSubmissionToTransaction({
      transaction,
      formRef,
      formSnapshot,
      submissionRef,
      submission,
    });
  });
};

export const persistIntakeSubmissionForServerTests = async (submission) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "persistIntakeSubmissionForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  return persistTeamIntakeSubmission(submission);
};

const claimIntakeDigest = async (formId) => {
  const db = requireFirestore();
  if (!db) {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    if (!form?.pendingDigestSince) return null;
    if (form.pendingDigestClaim?.leaseUntil > Date.now()) return null;
    const claim = {
      claimId: createId("intakeDigestClaim"),
      batchId: form.pendingDigestBatchId || form.pendingDigestSince,
      since: form.pendingDigestSince,
      attempts: form.pendingDigestAttempts || {},
      queryStarted: Boolean(
        form.pendingDigestBatchClosed || form.pendingDigestClaim?.queryStarted,
      ),
      legacy: Boolean(form.pendingDigestLegacy || !form.pendingDigestBatchId),
      leaseUntil: Date.now() + INTAKE_DIGEST_LEASE_MS,
    };
    await updateDocFields(COLLECTIONS.teamIntakeForms, formId, {
      pendingDigestClaim: claim,
    });
    return claim;
  }
  return db.runTransaction(async (transaction) => {
    const ref = db.collection(COLLECTIONS.teamIntakeForms).doc(formId);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return null;
    const form = snapshot.data();
    if (!form.pendingDigestSince) return null;
    if (form.pendingDigestClaim?.leaseUntil > Date.now()) return null;
    const existingClaim = form.pendingDigestClaim;
    const claim = {
      claimId: createId("intakeDigestClaim"),
      batchId:
        existingClaim?.batchId ||
        form.pendingDigestBatchId ||
        form.pendingDigestSince,
      since: existingClaim?.since || form.pendingDigestSince,
      attempts: existingClaim?.attempts || form.pendingDigestAttempts || {},
      queryStarted: Boolean(existingClaim?.queryStarted),
      legacy:
        existingClaim?.legacy ??
        Boolean(form.pendingDigestLegacy || !form.pendingDigestBatchId),
      leaseUntil: Date.now() + INTAKE_DIGEST_LEASE_MS,
    };
    claim.queryStarted = Boolean(
      claim.queryStarted || form.pendingDigestBatchClosed,
    );
    transaction.update(ref, { pendingDigestClaim: claim });
    return claim;
  });
};

const markIntakeDigestQueryStarted = async (formId, claim) => {
  const db = requireFirestore();
  if (!db) {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    if (form?.pendingDigestClaim?.claimId !== claim.claimId) return false;
    await updateDocFields(COLLECTIONS.teamIntakeForms, formId, {
      pendingDigestClaim: { ...form.pendingDigestClaim, queryStarted: true },
      pendingDigestBatchClosed: true,
    });
    return true;
  }
  return db.runTransaction(async (transaction) => {
    const ref = db.collection(COLLECTIONS.teamIntakeForms).doc(formId);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return false;
    const current = snapshot.data().pendingDigestClaim;
    if (current?.claimId !== claim.claimId) return false;
    transaction.update(ref, {
      pendingDigestClaim: { ...current, queryStarted: true },
      pendingDigestBatchClosed: true,
    });
    return true;
  });
};

const renewIntakeDigestClaim = async (formId, claim) => {
  const db = requireFirestore();
  if (!db) {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    if (form?.pendingDigestClaim?.claimId !== claim.claimId) return false;
    await updateDocFields(COLLECTIONS.teamIntakeForms, formId, {
      pendingDigestClaim: {
        ...form.pendingDigestClaim,
        leaseUntil: Date.now() + INTAKE_DIGEST_LEASE_MS,
      },
    });
    return true;
  }
  return db.runTransaction(async (transaction) => {
    const ref = db.collection(COLLECTIONS.teamIntakeForms).doc(formId);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return false;
    const current = snapshot.data().pendingDigestClaim;
    if (current?.claimId !== claim.claimId) return false;
    transaction.update(ref, {
      pendingDigestClaim: {
        ...current,
        leaseUntil: Date.now() + INTAKE_DIGEST_LEASE_MS,
      },
    });
    return true;
  });
};

const finishIntakeDigestClaim = async (
  formId,
  claim,
  { attempts, complete },
) => {
  const db = requireFirestore();
  const apply = (form) => {
    if (form?.pendingDigestClaim?.claimId !== claim.claimId) return null;
    if (!complete) {
      return {
        pendingDigestClaim: null,
        pendingDigestAttempts: attempts,
      };
    }
    const nextSince = form.pendingDigestNextSince || null;
    return {
      pendingDigestSince: nextSince,
      pendingDigestBatchId: nextSince ? form.pendingDigestNextBatchId : null,
      pendingDigestBatchClosed: false,
      pendingDigestAttempts: nextSince
        ? form.pendingDigestNextAttempts || {}
        : {},
      pendingDigestLegacy: false,
      pendingDigestNextSince: null,
      pendingDigestNextBatchId: null,
      pendingDigestNextAttempts: {},
      pendingDigestClaim: null,
    };
  };
  if (!db) {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    const updates = apply(form);
    if (updates)
      await updateDocFields(COLLECTIONS.teamIntakeForms, formId, updates);
    if (complete && updates?.pendingDigestSince) {
      armIntakeDigestTimer(
        formId,
        Math.max(
          0,
          INTAKE_DIGEST_WINDOW_MS -
            (Date.now() - new Date(updates.pendingDigestSince).getTime()),
        ),
      );
    }
    return;
  }
  const nextSince = await db.runTransaction(async (transaction) => {
    const ref = db.collection(COLLECTIONS.teamIntakeForms).doc(formId);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return null;
    const form = snapshot.data();
    const updates = apply(form);
    if (!updates) return undefined;
    transaction.update(ref, updates);
    return updates.pendingDigestSince;
  });
  if (complete && nextSince) {
    armIntakeDigestTimer(
      formId,
      Math.max(
        0,
        INTAKE_DIGEST_WINDOW_MS - (Date.now() - new Date(nextSince).getTime()),
      ),
    );
  }
};

const queryIntakeDigestSubmissions = async (formId, claim) => {
  const filters = [{ field: "formId", value: formId }];
  if (!claim.legacy) {
    filters.push({ field: "digestBatchId", value: claim.batchId });
  }
  const db = requireFirestore();
  if (!db) {
    return queryDocs(COLLECTIONS.teamIntakeSubmissions, filters, {
      limit: Number.MAX_SAFE_INTEGER,
    });
  }

  let query = db.collection(COLLECTIONS.teamIntakeSubmissions);
  for (const filter of filters) {
    query = query.where(filter.field, "==", filter.value);
  }
  const submissions = [];
  let cursor = null;
  while (true) {
    let pageQuery = query
      .orderBy(FieldPath.documentId())
      .limit(INTAKE_DIGEST_SUBMISSION_PAGE_SIZE);
    if (cursor) pageQuery = pageQuery.startAfter(cursor);
    const snapshot = await pageQuery.get();
    submissions.push(
      ...snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
    );
    if (snapshot.docs.length < INTAKE_DIGEST_SUBMISSION_PAGE_SIZE) break;
    cursor = snapshot.docs.at(-1);
  }
  return submissions;
};

const recordIntakeDigestDelivery = async (
  formId,
  claim,
  ledgerId,
  delivery,
) => {
  const db = requireFirestore();
  if (!db) {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    if (form?.pendingDigestClaim?.claimId !== claim.claimId) return false;
    await setDoc(COLLECTIONS.notificationDeliveries, ledgerId, delivery, {
      merge: true,
    });
    return true;
  }
  return db.runTransaction(async (transaction) => {
    const formRef = db.collection(COLLECTIONS.teamIntakeForms).doc(formId);
    const deliveryRef = db
      .collection(COLLECTIONS.notificationDeliveries)
      .doc(ledgerId);
    const [formSnapshot, deliverySnapshot] = await Promise.all([
      transaction.get(formRef),
      transaction.get(deliveryRef),
    ]);
    if (
      !formSnapshot.exists ||
      formSnapshot.data().pendingDigestClaim?.claimId !== claim.claimId
    ) {
      return false;
    }
    if (!deliverySnapshot.exists) {
      transaction.set(deliveryRef, delivery, { merge: true });
    }
    return true;
  });
};

const sendIntakeSubmissionDigestInner = async (formId) => {
  const claim = await claimIntakeDigest(formId);
  if (!claim) return;
  const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
  if (!form) return;
  const since = claim.since;
  const recipients =
    intakeNotifyRecipientsForServerTests ||
    (await listIntakeNotifyRecipients(form.churchId, form.teamIds || []));
  if (recipients.length === 0) {
    logAuthEvent("info", "intake.digest.no_recipients", { formId });
    await finishIntakeDigestClaim(formId, claim, {
      attempts: {},
      complete: true,
    });
    return;
  }
  if (!(await markIntakeDigestQueryStarted(formId, claim))) return;
  const allSubmissions = await queryIntakeDigestSubmissions(formId, claim);
  const batchSubmissions = allSubmissions.filter((submission) =>
    claim.legacy
      ? (submission.submittedAt || "") >= since &&
        (!submission.digestBatchId ||
          submission.digestBatchId === claim.batchId)
      : submission.digestBatchId === claim.batchId,
  );
  const submitterNames = collectDigestSubmitterNames(batchSubmissions, since);
  if (submitterNames.length === 0) {
    await finishIntakeDigestClaim(formId, claim, {
      attempts: {},
      complete: true,
    });
    return;
  }
  const church = await getChurchById(form.churchId);
  const { html, text } = await renderIntakeSubmissionsDigestEmail({
    churchName: church?.name || "",
    formName: form.name || "team availability",
    reviewUrl: `${APP_BASE_URL}/#/teams`,
    submitterNames,
  });
  const subject = `${submitterNames.length} new ${form.name || "intake"} ${
    submitterNames.length === 1 ? "response" : "responses"
  }`;
  const successful = [];
  let retrying = 0;
  const attempts = { ...(claim.attempts || {}) };
  let lostClaim = false;
  for (const to of recipients) {
    const key = notificationDeliveryKey({
      recipient: to,
      event: "intake.digest",
      subject: formId,
      occurrence: claim.batchId,
    });
    const ledgerId = hashValue(`${form.churchId}|${key}`);
    if (await getDoc(COLLECTIONS.notificationDeliveries, ledgerId)) {
      successful.push(to);
      continue;
    }
    if (!(await renewIntakeDigestClaim(formId, claim))) {
      lostClaim = true;
      break;
    }
    const attemptKey = hashValue(to.trim().toLowerCase());
    const attemptCount = Number(attempts[attemptKey] || 0);
    if (attemptCount >= INTAKE_DIGEST_MAX_ATTEMPTS) {
      logAuthEvent("warn", "intake.digest.retry_exhausted", {
        formId,
        attemptCount,
      });
      continue;
    }
    let deliveryPhase = "provider";
    try {
      // One email per recipient keeps addresses private.
      // Resend honors this stable key if delivery succeeds but the process
      // crashes before the Firestore ledger write (for up to 24 hours).
      await sendEmail({
        to,
        subject,
        textBody: text,
        htmlBody: html,
        tags: { type: "intake_digest" },
        idempotencyKey: `intake-digest/${ledgerId}`,
        requireProviderAcceptance: true,
        timeoutMs:
          intakeDigestProviderTimeoutForServerTests ||
          INTAKE_DIGEST_PROVIDER_TIMEOUT_MS,
      });
      logAuthEvent("info", "intake.digest.provider_accepted", { formId });
      deliveryPhase = "ledger";
      // A timeout or process stop can leave provider acceptance unknown.
      // Resend honors this stable key for up to 24 hours; after that the
      // provider outcome cannot be recovered from our delivery ledger alone.
      // Record success only while this worker still owns the claim.
      const recorded = await recordIntakeDigestDelivery(
        formId,
        claim,
        ledgerId,
        {
          deliveryKey: key,
          recipient: to,
          event: "intake.digest",
          subject: formId,
          occurrence: claim.batchId,
          churchId: form.churchId,
          createdAt: nowIso(),
        },
      );
      if (!recorded) {
        lostClaim = true;
        break;
      }
      successful.push(to);
      delete attempts[attemptKey];
      logAuthEvent("info", "intake.digest.delivery_succeeded", { formId });
    } catch (error) {
      attempts[attemptKey] = attemptCount + 1;
      retrying += 1;
      logAuthEvent("warn", "intake.digest.delivery_failed", {
        formId,
        attemptCount: attemptCount + 1,
        errorName: error?.name || "Error",
        phase: deliveryPhase,
      });
    }
  }
  if (lostClaim) return;
  const exhausted = recipients.length - successful.length - retrying;
  await finishIntakeDigestClaim(formId, claim, {
    attempts,
    complete: successful.length + exhausted === recipients.length,
  });
};

// Re-entrancy guard prevents same-process timers and submissions from sending
// one form concurrently. The pending marker remains durable until delivery
// succeeds for each eligible recipient or its bounded retries are exhausted.
export const sendIntakeSubmissionDigest = async (formId) => {
  intakeDigestTimers.delete(formId);
  if (intakeDigestInFlight.has(formId)) {
    armIntakeDigestTimer(formId);
    return;
  }
  intakeDigestInFlight.add(formId);
  try {
    await sendIntakeSubmissionDigestInner(formId);
  } finally {
    intakeDigestInFlight.delete(formId);
  }
};

const armIntakeDigestTimer = (formId, delayMs = INTAKE_DIGEST_WINDOW_MS) => {
  const existing = intakeDigestTimers.get(formId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(
    () => {
      sendIntakeSubmissionDigest(formId).catch((error) =>
        logAuthEvent("warn", "intake.digest.error", {
          formId,
          errorName: error?.name || "Error",
        }),
      );
    },
    Math.max(0, delayMs),
  );
  if (typeof timer.unref === "function") timer.unref();
  intakeDigestTimers.set(formId, timer);
};

const scheduleIntakeSubmissionDigest = async (
  formId,
  submittedAt = nowIso(),
  knownForm = null,
) => {
  if (intakeDigestSchedulingFailureForServerTests) {
    throw new Error("Simulated intake digest scheduling failure");
  }
  const form = knownForm || (await getDoc(COLLECTIONS.teamIntakeForms, formId));
  if (!form) return;
  if (intakeDigestInFlight.has(formId)) {
    logAuthEvent("info", "intake.digest.scheduled", {
      formId,
      action: "in-flight-rearm",
    });
    armIntakeDigestTimer(formId);
    return;
  }
  const action = decideDigestAction({
    pendingSince: form.pendingDigestSince,
    hasArmedTimer: intakeDigestTimers.has(formId),
    nowMs: Date.now(),
    windowMs: INTAKE_DIGEST_WINDOW_MS,
  });
  if (action === "noop") return;
  logAuthEvent("info", "intake.digest.scheduled", { formId, action });
  if (action === "flush-now") {
    await sendIntakeSubmissionDigest(formId);
    return;
  }
  if (action === "open-window") {
    const batchId = createId("intakeDigest");
    await updateDocFields(COLLECTIONS.teamIntakeForms, formId, {
      pendingDigestSince: submittedAt,
      pendingDigestBatchId: batchId,
      pendingDigestAttempts: {},
    });
  }
  // "open-window" and "arm-timer" both schedule the send.
  const remainingWindowMs =
    action === "arm-timer"
      ? Math.max(
          0,
          INTAKE_DIGEST_WINDOW_MS -
            (Date.now() - new Date(form.pendingDigestSince).getTime()),
        )
      : INTAKE_DIGEST_WINDOW_MS;
  armIntakeDigestTimer(formId, remainingWindowMs);
};

export const recoverPendingIntakeSubmissionDigests = async () => {
  if (intakeDigestRecoveryInFlight) return;
  intakeDigestRecoveryInFlight = true;
  try {
    const db = requireFirestore();
    let forms;
    if (db) {
      let query = db
        .collection(COLLECTIONS.teamIntakeForms)
        .where("pendingDigestSince", ">", "")
        .orderBy("pendingDigestSince")
        .orderBy(FieldPath.documentId())
        .limit(INTAKE_DIGEST_RECOVERY_BATCH_LIMIT);
      if (intakeDigestRecoveryCursor) {
        query = query.startAfter(
          intakeDigestRecoveryCursor.since,
          intakeDigestRecoveryCursor.id,
        );
      }
      const snapshot = await query.get();
      forms = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      const last = forms.at(-1);
      intakeDigestRecoveryCursor =
        forms.length === INTAKE_DIGEST_RECOVERY_BATCH_LIMIT && last
          ? { since: last.pendingDigestSince, id: last.id }
          : null;
    } else {
      forms = await queryDocs(
        COLLECTIONS.teamIntakeForms,
        [{ field: "pendingDigestSince", op: ">", value: "" }],
        { limit: 100000 },
      );
      forms.sort(
        (a, b) =>
          a.pendingDigestSince.localeCompare(b.pendingDigestSince) ||
          a.id.localeCompare(b.id),
      );
      if (intakeDigestRecoveryCursor) {
        forms = forms.filter(
          (form) =>
            form.pendingDigestSince > intakeDigestRecoveryCursor.since ||
            (form.pendingDigestSince === intakeDigestRecoveryCursor.since &&
              form.id > intakeDigestRecoveryCursor.id),
        );
      }
      const hasMore = forms.length > INTAKE_DIGEST_RECOVERY_BATCH_LIMIT;
      forms = forms.slice(0, INTAKE_DIGEST_RECOVERY_BATCH_LIMIT);
      const last = forms.at(-1);
      intakeDigestRecoveryCursor =
        hasMore && last
          ? { since: last.pendingDigestSince, id: last.id }
          : null;
    }
    if (forms.length > 0) {
      logAuthEvent("info", "intake.digest.recovery_scan", {
        pendingFormCount: forms.length,
      });
    }
    await Promise.all(
      forms.map((form) =>
        scheduleIntakeSubmissionDigest(
          form.id || form.formId,
          form.pendingDigestSince,
          form,
        ),
      ),
    );
  } catch (error) {
    logAuthEvent("warn", "intake.digest.recovery_failed", {
      errorName: error?.name || "Error",
    });
  } finally {
    intakeDigestRecoveryInFlight = false;
  }
};

export const startIntakeSubmissionDigestRecovery = () => {
  if (intakeDigestRecoveryTimer) return;
  void recoverPendingIntakeSubmissionDigests();
  intakeDigestRecoveryTimer = setInterval(
    () => void recoverPendingIntakeSubmissionDigests(),
    INTAKE_DIGEST_RECOVERY_INTERVAL_MS,
  );
  if (typeof intakeDigestRecoveryTimer.unref === "function") {
    intakeDigestRecoveryTimer.unref();
  }
};

// --- Schedule response digest ---------------------------------------------
// Same shape as the intake digest, and deliberately the same 20-minute window:
// one mechanism to reason about. A send produces a burst of answers in the first
// hour, and one email per answer would be filtered within a week.
//
// Pending markers and frozen batches survive restarts. Only new work waits for
// coalescing; existing batches resume after their lease or a bounded retry delay.
const RESPONSE_DIGEST_WINDOW_MS =
  Number(process.env.AUTH_SCHEDULE_RESPONSE_DIGEST_WINDOW_MS) || 20 * 60 * 1000;
const responseDigestTimers = new Map();
const responseDigestInFlight = new Set();
const RESPONSE_DIGEST_RETRY_MS = 60 * 1000;

const responseDigestDelay = (schedule, retry = false) => {
  const batch = schedule.pendingResponseDigestBatch;
  if (batch) {
    const leaseRemaining = (batch.leaseUntil || 0) - Date.now();
    return leaseRemaining > 0 ? leaseRemaining : retry ? RESPONSE_DIGEST_RETRY_MS : 0;
  }
  const remaining = RESPONSE_DIGEST_WINDOW_MS -
    (Date.now() - new Date(schedule.pendingResponseDigestSince).getTime());
  return Math.max(retry ? RESPONSE_DIGEST_RETRY_MS : 0, remaining);
};

// Only digest metadata and the exact conflicts read by this batch are changed.
// Firestore transactions protect the lease and preserve concurrent responses.
const updateResponseDigestState = async (scheduleId, change) => {
  const db = requireFirestore();
  if (db) {
    return db.runTransaction(async (transaction) => {
      const ref = db.collection(COLLECTIONS.teamSchedules).doc(scheduleId);
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return null;
      const patch = change(snapshot.data());
      if (!patch) return null;
      transaction.update(ref, patch);
      return { ...snapshot.data(), ...patch };
    });
  }
  const store = collectionMap[COLLECTIONS.teamSchedules];
  const schedule = store.get(scheduleId);
  if (!schedule) return null;
  const patch = change(schedule);
  if (!patch) return null;
  store.set(scheduleId, { ...schedule, ...patch });
  return { ...schedule, ...patch };
};

const finishResponseDigest = (scheduleId, batch) =>
  updateResponseDigestState(scheduleId, (current) => {
    if (current.pendingResponseDigestBatch?.claimId !== batch.claimId) return null;
    if (current.churchId !== batch.churchId || (current.teamId || null) !== batch.teamId) return null;
    const conflicts = { ...normalizePendingBlockoutConflicts(current.pendingBlockoutConflicts) };
    for (const [key, value] of Object.entries(batch.conflicts)) {
      if (JSON.stringify(conflicts[key]) === JSON.stringify(value)) delete conflicts[key];
    }
    const hasNewResponses = Object.values(current.responses || {}).some((row) =>
      Object.values(row || {}).some((record) => record?.respondedAt >= batch.nextSince),
    );
    return {
      pendingResponseDigestBatch: null,
      pendingResponseDigestSince: hasNewResponses || Object.keys(conflicts).length > 0
        ? batch.nextSince : null,
      pendingBlockoutConflicts: conflicts,
    };
  });

const deliverResponseDigest = async (scheduleId, prepared) => {
  const claimId = crypto.randomUUID();
  const claimed = await updateResponseDigestState(scheduleId, (current) => {
    if (!current.pendingResponseDigestSince) return null;
    const existing = current.pendingResponseDigestBatch;
    if (existing?.leaseUntil > Date.now()) return null;
    if (!existing && current.pendingResponseDigestSince !== prepared.since) return null;
    const batch = existing || prepared;
    if (current.churchId !== batch.churchId || (current.teamId || null) !== batch.teamId) {
      // Keep the pending window, but rebuild content for the current owner.
      return { pendingResponseDigestBatch: null };
    }
    return { pendingResponseDigestBatch: {
      ...(existing || prepared), claimId,
      leaseUntil: Date.now() + INTAKE_DIGEST_LEASE_MS,
    } };
  });
  if (!claimed) return;
  const batch = claimed.pendingResponseDigestBatch;
  if (!batch) {
    logAuthEvent("info", "schedule.responses.digest.owner_changed", { scheduleId });
    return;
  }
  try {
    // Re-evaluate active teams, membership, assignments and opt-outs on retry.
    const recipients = await listTeamLeadNotifyRecipients(
      claimed.churchId, [claimed.teamId].filter(Boolean), "scheduleResponses",
    );
    if (recipients.length === 0 || !batch.email) {
      logAuthEvent("info", "schedule.responses.digest.no_delivery", {
        scheduleId, reason: recipients.length === 0 ? "no_recipients" : "no_entries",
      });
      await finishResponseDigest(scheduleId, batch);
      return;
    }
    let retrying = false;
    const attempts = { ...(batch.attempts || {}) };
    for (const to of recipients) {
      const key = notificationDeliveryKey({
        recipient: to, event: "schedule.responses.digest", subject: scheduleId,
        occurrence: batch.batchId,
      });
      const ledgerId = hashValue(`${claimed.churchId}|${key}`);
      if (await getDoc(COLLECTIONS.notificationDeliveries, ledgerId)) continue;
      const attemptKey = hashValue(to.trim().toLowerCase());
      const attemptCount = Number(attempts[attemptKey] || 0);
      if (attemptCount >= INTAKE_DIGEST_MAX_ATTEMPTS) {
        logAuthEvent("warn", "schedule.responses.digest.retry_exhausted", { scheduleId, attemptCount });
        continue;
      }
      const renewed = await updateResponseDigestState(scheduleId, (current) =>
        current.pendingResponseDigestBatch?.claimId === claimId &&
        current.churchId === batch.churchId && (current.teamId || null) === batch.teamId ? {
          pendingResponseDigestBatch: {
            ...current.pendingResponseDigestBatch,
            leaseUntil: Date.now() + INTAKE_DIGEST_LEASE_MS,
          },
        } : null,
      );
      if (!renewed) return;
      let deliveryPhase = "provider";
      try {
        await sendEmail({
          ...batch.email, to, tags: { type: "schedule_responses_digest" },
          requireProviderAcceptance: true,
          idempotencyKey: `schedule-response-digest/${ledgerId}`,
          timeoutMs: intakeDigestProviderTimeoutForServerTests || INTAKE_DIGEST_PROVIDER_TIMEOUT_MS,
        });
        logAuthEvent("info", "schedule.responses.digest.provider_accepted", { scheduleId });
        deliveryPhase = "ledger";
        await setDoc(COLLECTIONS.notificationDeliveries, ledgerId, {
          deliveryKey: key, recipient: to, event: "schedule.responses.digest",
          subject: scheduleId, occurrence: batch.batchId,
          churchId: claimed.churchId, createdAt: nowIso(),
        });
        logAuthEvent("info", "schedule.responses.digest.delivery_recorded", { scheduleId });
      } catch (error) {
        const nextAttemptCount = attemptCount + 1;
        const recorded = await updateResponseDigestState(scheduleId, (current) =>
          current.pendingResponseDigestBatch?.claimId === claimId &&
          current.churchId === batch.churchId && (current.teamId || null) === batch.teamId ? {
            pendingResponseDigestBatch: {
              ...current.pendingResponseDigestBatch,
              attempts: { ...current.pendingResponseDigestBatch.attempts, [attemptKey]: nextAttemptCount },
            },
          } : null,
        );
        if (!recorded) return;
        attempts[attemptKey] = nextAttemptCount;
        if (nextAttemptCount < INTAKE_DIGEST_MAX_ATTEMPTS) retrying = true;
        else logAuthEvent("warn", "schedule.responses.digest.retry_exhausted", {
          scheduleId, attemptCount: nextAttemptCount,
        });
        logAuthEvent("warn", "schedule.responses.digest.delivery_failed", {
          scheduleId, attemptCount: nextAttemptCount, errorName: error?.name || "Error", phase: deliveryPhase,
        });
      }
    }
    if (!retrying) await finishResponseDigest(scheduleId, batch);
  } finally {
    await updateResponseDigestState(scheduleId, (current) =>
      current.pendingResponseDigestBatch?.claimId === claimId ? {
        pendingResponseDigestBatch: { ...current.pendingResponseDigestBatch, leaseUntil: 0 },
      } : null,
    );
  }
};

const sendScheduleResponseDigestInner = async (scheduleId) => {
  const schedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
  if (!schedule?.pendingResponseDigestSince) return;
  if (schedule.pendingResponseDigestBatch) {
    return deliverResponseDigest(scheduleId, schedule.pendingResponseDigestBatch);
  }
  const since = schedule.pendingResponseDigestSince;
  // The boundary between "reported by this digest" and "arrived while it was
  // sending". Taken from the read, not the send, so nothing can fall between.
  const readAt = nowIso();
  const batch = {
    batchId: crypto.randomUUID(), since, nextSince: readAt,
    churchId: schedule.churchId, teamId: schedule.teamId || null,
    conflicts: normalizePendingBlockoutConflicts(schedule.pendingBlockoutConflicts),
    email: null,
  };

  // Every fallible step happens before the marker is cleared, so a transient
  // failure degrades to "late", never "lost".
  const recipients = await listTeamLeadNotifyRecipients(
    schedule.churchId,
    [schedule.teamId].filter(Boolean),
    "scheduleResponses",
  );
  if (recipients.length === 0) {
    return deliverResponseDigest(scheduleId, batch);
  }

  const members = await queryDocs(
    COLLECTIONS.teamRosterMembers,
    [{ field: "churchId", value: schedule.churchId }],
    { limit: 5000 },
  );
  const nameById = new Map(
    members.map((row) => [
      row.memberId,
      `${row.firstName || ""} ${row.lastName || ""}`.trim() || "Someone",
    ]),
  );
  (schedule.guests || []).forEach((guest) => {
    if (guest?.guestId) nameById.set(guest.guestId, guest.name || "Guest");
  });
  const positions = await queryDocs(
    COLLECTIONS.teamPositions,
    [{ field: "churchId", value: schedule.churchId }],
    { limit: 5000 },
  );
  const positionNameById = new Map(
    positions.map((row) => [row.positionId, row.name]),
  );

  // Blockouts join the same email rather than getting their own. To an owner a
  // blockout and a decline are the same job — refill this slot — and two
  // messages twenty minutes apart about the same Sunday is how a digest starts
  // getting ignored. They cannot be filtered by timestamp the way responses are
  // (a blockout range carries none), so they come from a recorded map that is
  // re-verified here against live assignments and live blockout dates: anything
  // fixed or undone during the window quietly produces no line.
  const blockoutConflicts = verifiedBlockoutConflicts(
    schedule.pendingBlockoutConflicts,
    {
      schedule,
      blockoutRangesByMemberId: new Map(
        members.map((row) => [row.memberId, row.blockoutDates || []]),
      ),
      readHolder: readAssignmentCellHolderId,
    },
  );
  const entries = buildScheduleDigestEntries({
    schedule: { ...schedule, responses: Object.fromEntries(
      Object.entries(schedule.responses || {}).map(([id, row]) => [id,
        Object.fromEntries(Object.entries(row || {}).filter(([, record]) => record?.respondedAt < readAt)),
      ]),
    ) },
    since,
    blockoutConflicts,
    nameById,
    positionNameById,
  });

  if (entries.length === 0) {
    // Conflicts that failed verification go too: the slot was refilled or the
    // blockout undone, so there is nothing to report and nothing to keep.
    return deliverResponseDigest(scheduleId, batch);
  }

  const church = await getChurchById(schedule.churchId);
  const { html, text } = await renderScheduleResponsesDigestEmail({
    churchName: church?.name || "",
    scheduleName: schedule.name || "",
    reviewUrl: `${APP_BASE_URL}/#/teams`,
    responses: entries,
  });
  const subject = scheduleDigestSubject(entries, schedule.name);

  return deliverResponseDigest(scheduleId, {
    ...batch, email: { subject, textBody: text, htmlBody: html },
  });
};

export const sendScheduleResponseDigest = async (scheduleId) => {
  const existingTimer = responseDigestTimers.get(scheduleId);
  if (existingTimer) clearTimeout(existingTimer);
  responseDigestTimers.delete(scheduleId);
  if (responseDigestInFlight.has(scheduleId)) return;
  responseDigestInFlight.add(scheduleId);
  try {
    await sendScheduleResponseDigestInner(scheduleId);
  } finally {
    responseDigestInFlight.delete(scheduleId);
    const current = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
    if (current?.pendingResponseDigestSince) {
      armResponseDigestTimer(scheduleId, responseDigestDelay(current, true));
    }
  }
};

const armResponseDigestTimer = (scheduleId, delayMs = RESPONSE_DIGEST_WINDOW_MS) => {
  const existing = responseDigestTimers.get(scheduleId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    sendScheduleResponseDigest(scheduleId).catch((error) =>
      logAuthEvent("warn", "schedule.responses.digest.error", {
        scheduleId,
        errorName: error?.name || "Error",
      }),
    );
  }, Math.max(0, delayMs));
  if (typeof timer.unref === "function") timer.unref();
  responseDigestTimers.set(scheduleId, timer);
};

/** Called after every answer; coalesces a burst into one email per schedule. */
const scheduleAssignmentResponseDigest = async (
  scheduleId,
  respondedAt = nowIso(),
) => {
  const schedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
  if (!schedule) return;
  const action = decideDigestAction({
    pendingSince: schedule.pendingResponseDigestSince,
    hasArmedTimer: responseDigestTimers.has(scheduleId),
    nowMs: Date.now(),
    windowMs: RESPONSE_DIGEST_WINDOW_MS,
  });
  if (action === "noop") return;
  if (action === "flush-now") {
    await sendScheduleResponseDigest(scheduleId);
    return;
  }
  if (action === "open-window") {
    await updateResponseDigestState(scheduleId, (current) =>
      current.pendingResponseDigestSince ? null : { pendingResponseDigestSince: respondedAt },
    );
  }
  const pending = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
  if (pending?.pendingResponseDigestSince) {
    armResponseDigestTimer(scheduleId, responseDigestDelay(pending));
  }
};

let responseDigestRecoveryTimer = null;
let responseDigestRecoveryInFlight = false;
let responseDigestRecoveryCursor = null;

export const recoverPendingScheduleResponseDigests = async () => {
  if (responseDigestRecoveryInFlight) return;
  responseDigestRecoveryInFlight = true;
  try {
    const db = requireFirestore();
    let schedules;
    if (db) {
      let query = db.collection(COLLECTIONS.teamSchedules)
        .where("pendingResponseDigestSince", ">", "")
        .orderBy("pendingResponseDigestSince").orderBy(FieldPath.documentId())
        .limit(INTAKE_DIGEST_RECOVERY_BATCH_LIMIT);
      if (responseDigestRecoveryCursor) query = query.startAfter(
        responseDigestRecoveryCursor.since, responseDigestRecoveryCursor.id,
      );
      schedules = (await query.get()).docs.map((doc) => ({ ...doc.data(), id: doc.id }));
    } else {
      schedules = (await queryDocs(COLLECTIONS.teamSchedules,
        [{ field: "pendingResponseDigestSince", op: ">", value: "" }], { limit: 100000 },
      )).sort((a, b) => a.pendingResponseDigestSince.localeCompare(b.pendingResponseDigestSince) || a.id.localeCompare(b.id));
      if (responseDigestRecoveryCursor) schedules = schedules.filter((schedule) =>
        schedule.pendingResponseDigestSince > responseDigestRecoveryCursor.since ||
        (schedule.pendingResponseDigestSince === responseDigestRecoveryCursor.since && schedule.id > responseDigestRecoveryCursor.id),
      );
      schedules = schedules.slice(0, INTAKE_DIGEST_RECOVERY_BATCH_LIMIT);
    }
    const last = schedules.at(-1);
    responseDigestRecoveryCursor = schedules.length === INTAKE_DIGEST_RECOVERY_BATCH_LIMIT
      ? { since: last.pendingResponseDigestSince, id: last.id } : null;
    for (const schedule of schedules) {
      if (responseDigestTimers.has(schedule.id) || responseDigestInFlight.has(schedule.id)) continue;
      const remaining = responseDigestDelay(schedule);
      if (remaining <= 0) await sendScheduleResponseDigest(schedule.id);
      else armResponseDigestTimer(schedule.id, remaining);
    }
  } catch (error) {
    logAuthEvent("warn", "schedule.responses.digest.recovery_failed", { errorName: error?.name || "Error" });
  } finally {
    responseDigestRecoveryInFlight = false;
  }
};

export const startScheduleResponseDigestRecovery = () => {
  if (responseDigestRecoveryTimer) return;
  void recoverPendingScheduleResponseDigests();
  responseDigestRecoveryTimer = setInterval(
    () => void recoverPendingScheduleResponseDigests(), INTAKE_DIGEST_RECOVERY_INTERVAL_MS,
  );
  responseDigestRecoveryTimer.unref?.();
};

let scheduleAssignmentResponseDigestForHandlers = scheduleAssignmentResponseDigest;

export const setScheduleAssignmentResponseDigestForServerTests = (handler = null) => {
  if (process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT !== "1") {
    throw new Error(
      "setScheduleAssignmentResponseDigestForServerTests requires WORSHIPSYNC_SERVER_TEST_SUPPORT=1",
    );
  }
  if (authRuntimeInfo.hasFirestore) {
    throw new Error(
      "setScheduleAssignmentResponseDigestForServerTests refuses to run while Firestore is configured",
    );
  }
  if (handler !== null && typeof handler !== "function") {
    throw new TypeError("The response digest test handler must be a function or null.");
  }
  scheduleAssignmentResponseDigestForHandlers =
    handler || scheduleAssignmentResponseDigest;
};

const authorizationShadow = authorizationShadowRuntime();
const assertCurrentHumanCredentialAuthority = async ({ securityContext, transaction, currentMembership, userId, churchId }) => {
  const req = securityContext?.req;
  const session = securityContext?.session;
  const resolution = req?.[HUMAN_CREDENTIAL_RESOLUTION];
  const authorizationScope = session?.authorizationScope;
  const membership = session?.membership;
  const deviceId = authorizationScope?.trustedDeviceId || session?.device?.deviceId;
  if (!resolution?.id || !resolution.rawToken || !membership?.membershipId ||
      !authorizationScope?.applicationCredentialId ||
      !Number.isSafeInteger(authorizationScope.applicationCredentialRevision) ||
      !deviceId || !Number.isSafeInteger(authorizationScope.trustedDeviceRevision)) {
    throw authorizationStateUnavailable();
  }
  return assertHardenedHumanTokenAuthorityIsCurrent({
    db: requireFirestore(),
    resolution,
    userId,
    churchId,
    membership,
    credentialClaims: {
      applicationCredentialId: authorizationScope.applicationCredentialId,
      applicationCredentialRevision: authorizationScope.applicationCredentialRevision,
    },
    trustedDevice: {
      deviceId,
      authorizationRevision: authorizationScope.trustedDeviceRevision,
    },
    transaction,
    currentMembership,
  });
};
const assertScopedScheduleMutationAuthority = assertCurrentHumanCredentialAuthority;
const teamLeadershipManager = createTeamLeadershipManager({
  firestore: requireFirestore,
  restrictiveAuthorizationFences,
  assertCurrentAuthority: assertCurrentHumanCredentialAuthority,
  dispatchOutboxBestEffort: dispatchAuthorizationOutboxBestEffort,
  environment: process.env,
});
const teamLeadershipRosterService = createTeamLeadershipRosterService({
  firestore: requireFirestore,
  assertCurrentAuthority: assertCurrentHumanCredentialAuthority,
  environment: process.env,
});
const teamsAuthHandlers = createTeamsAuthHandlers({
  COLLECTIONS,
  scheduleIntakeSubmissionDigest,
  appendIntakeSubmissionToTransaction,
  persistTeamIntakeSubmission,
  scheduleAssignmentResponseDigest: (...args) =>
    scheduleAssignmentResponseDigestForHandlers(...args),
  shadowAuthorization: authorizationShadow.flags.shadowEnabled
    ? authorizationShadow.compare
    : undefined,
  addSecurityEvent,
  createSecurityEventRecord,
  // Shared so member contact addresses normalize identically to account
  // emails; divergence here would make linked/unlinked comparisons unreliable.
  normalizeEmail,
  // Used to prove a target account actually belongs to the church before a
  // roster member may be linked to it.
  listMembershipsForChurch,
  requireHumanSession,
  assertCsrf,
  createId,
  deleteDoc,
  enforceRateLimit,
  getClientIp,
  getDoc,
  hashValue,
  httpError,
  nowIso,
  queryDocs,
  randomSecret,
  readChurchServiceTimes,
  readChurchServiceTimesForTransfer,
  updateChurchServiceTimes,
  readChurchPublicBoardHeaderLogoUrl,
  readChurchPublicBrandingChrome,
  requireAdminSession,
  requireServicesEditSession,
  requireServicesViewSession,
  requireServicesWorkspaceViewSession,
  requireServicePlansViewSession,
  requireTeamsEditSession,
  requireTeamsEditForTeamSession,
  linkVolunteerRosterMember: volunteerIdentityOperations.linkRosterMember,
  unlinkVolunteerRosterMember: volunteerIdentityOperations.unlinkRosterMember,
  deleteVolunteerRosterMember: volunteerIdentityOperations.deleteRosterMember,
  teamLeadershipManager,
  teamLeadershipRosterService,
  assertScopedScheduleMutationAuthority,
  requireScheduleMicrophoneEditSession,
  requireTeamsViewSession,
  requireBroadTeamsViewSession,
  resolveRequestBootstrap,
  getSessionActorUid,
  requireFirestore,
  saveNotificationEventIntents: (...args) =>
    notificationIntentHandlers.saveEventIntents(...args),
  sendTeamIntakeNotificationIntent: (...args) =>
    notificationIntentHandlers.sendTeamIntakeIntent(...args),
  prepareTeamIntakeNotificationIntent: (...args) =>
    notificationIntentHandlers.prepareTeamIntakeIntent(...args),
  setDoc,
  updateDocFields,
  updateDocMapKeys,
  // Assignment notifications need the same primitives the intake digest uses.
  getUserByUid,
  getChurchById,
  getSmsConsentForChurchPhone: (churchId, phoneNumber) =>
    getDoc(
      COLLECTIONS.smsConsents,
      smsConsentIdForChurchPhone(churchId, String(phoneNumber || "").trim()),
    ),
  smsProviderFactory: getSmsProviderForConfig,
  sendEmail,
  servicePlanFromEmail: resendServicePlanFromEmail,
  emailDeliveryConfigured: Boolean(resendClient),
  renderScheduleAssignmentEmail,
  renderScheduleResponsesDigestEmail,
  renderServicePlanShareEmail,
  // Takes the member record rather than an address, so the public endpoint that
  // calls it has no way to redirect the invite.
  sendRosterMemberInvite,
  logAuthEvent,
});

export const recoverPendingTeamSchedulePublicationEvents = () =>
  teamsAuthHandlers.recoverPendingTeamSchedulePublicationEvents();
export const startTeamSchedulePublicationEventRecovery = () =>
  teamsAuthHandlers.startTeamSchedulePublicationEventRecovery();

const smsStatusWebhookHandler = createSmsStatusWebhookHandler({
  COLLECTIONS, getDoc, requireFirestore,
  queryDocs,
  setDoc,
  nowIso,
  validateSignature: validateTwilioWebhookSignature,
  normalizeStatus: normalizeTwilioStatus,
  getAuthToken: () => process.env.TWILIO_AUTH_TOKEN || "",
  getCallbackUrl: (req) => twilioStatusCallbackUrlForRequest(resolveTwilioStatusCallbackUrl(), req),
});

const smsInboundWebhookHandler = createSmsInboundWebhookHandler({
  COLLECTIONS,
  getDoc,
  hashValue,
  nowIso,
  queryDocs,
  requireFirestore,
  setDoc,
  validateSignature: validateTwilioWebhookSignature,
  getAuthToken: () => process.env.TWILIO_AUTH_TOKEN || "",
  getCallbackUrl: () => resolveTwilioInboundCallbackUrl(),
});

const notificationIntentHandlers = createNotificationIntentHandlers({
  COLLECTIONS,
  assertCsrf,
  createId,
  deleteDoc,
  getDoc,
  hashValue,
  httpError,
  nowIso,
  queryDocs,
  requireFirestore,
  requireTeamsEdit: requireTeamsEditSession,
  authorizeCustomMember: (...args) =>
    teamsAuthHandlers.requireCustomMessageMemberEdit(...args),
  authorizeMessagingHistory: (...args) =>
    teamsAuthHandlers.requireMessagingHistoryAccess(...args),
  authorizeSchedule: (...args) =>
    teamsAuthHandlers.requireTeamScheduleNotificationEdit(...args),
  authorizeScheduleActor: (...args) =>
    authorizeScheduleInitialSmsActor(...args),
  authorizeAvailabilityForm: (...args) =>
    teamsAuthHandlers.requireTeamAvailabilityFormEdit(...args),
  isAvailabilityRecipientInFormScope: (...args) =>
    teamsAuthHandlers.isAvailabilityRecipientInFormScope(...args),
  getSmsConsentForChurchPhone: (churchId, phoneNumber) =>
    getDoc(
      COLLECTIONS.smsConsents,
      smsConsentIdForChurchPhone(churchId, phoneNumber),
    ),
  smsProviderFactory: getSmsProviderForConfig,
  validateTwilioStatusCallbackUrl: () => resolveTwilioStatusCallbackUrl(),
  setDoc,
  prepareAvailabilityNotificationRecipients: (...args) =>
    teamsAuthHandlers.prepareAvailabilityNotificationRecipients(...args),
  resolveAvailabilityNotificationContext: (...args) =>
    teamsAuthHandlers.resolveAvailabilityNotificationContext(...args),
  resolveScheduleNotificationContext: (...args) =>
    teamsAuthHandlers.resolveScheduleNotificationContext(...args),
  prepareScheduleInitialSmsRecipients: (...args) =>
    teamsAuthHandlers.prepareScheduleInitialSmsRecipients(...args),
  validateReplacementCandidate: (...args) =>
    teamsAuthHandlers.validateReplacementCandidate(...args),
});

export const startScheduleInitialSmsBatchDispatcher = () =>
  notificationIntentHandlers.startScheduleBatchDispatcher();
export const stopScheduleInitialSmsBatchDispatcher = (options) =>
  notificationIntentHandlers.stopScheduleBatchDispatcher(options);

const isInviteSmsConsentEnabled = () =>
  process.env.SMS_INVITE_CONSENT_ENABLED === "true";

const getAcceptedInviteSmsContext = async ({ inviteToken, idToken }) => {
  if (!isInviteSmsConsentEnabled()) {
    throw httpError(503, "SMS signup from invitations is not available yet.");
  }
  const token = String(inviteToken || "").trim();
  const identityToken = String(idToken || "").trim();
  if (!token || !identityToken) {
    throw httpError(401, "Sign in with the invited email address to continue.");
  }
  const invite = await findDocByTokenHash(COLLECTIONS.invites, token);
  if (!invite || invite.status !== "accepted") {
    throw httpError(409, "Accept the church invite before signing up for SMS.");
  }
  const verified = await verifyIdToken(identityToken);
  if (normalizeEmail(verified.email || "") !== invite.email) {
    throw httpError(403, "This invite is for a different email address.");
  }
  const membership = await getDoc(
    COLLECTIONS.memberships,
    membershipIdFor({ churchId: invite.churchId, userId: verified.uid }),
  );
  if (!membership || membership.status !== "active") {
    throw httpError(403, "Join the church before signing up for SMS.");
  }

  const memberId = String(invite.memberId || "").trim();
  const member = memberId
    ? await getDoc(COLLECTIONS.teamRosterMembers, memberId)
    : null;
  const linkedMember =
    member &&
    member.churchId === invite.churchId &&
    (!member.userId || member.userId === verified.uid) &&
    !member.archivedAt
      ? member
      : null;
  const rosterPhoneNumber = normalizeUsPhoneNumber(
    linkedMember?.phoneNumber || "",
  ) || "";

  return {
    invite,
    user: { uid: verified.uid, email: invite.email },
    memberId: linkedMember ? memberId : "",
    rosterPhoneNumber,
  };
};

export const authHandlers = {
  handleSmsStatusWebhook: smsStatusWebhookHandler,
  handleSmsInboundWebhook: smsInboundWebhookHandler,
  ...notificationIntentHandlers,
  async getAuthMe(req, res) {
    try {
      const humanBootstrap = await resolveHumanBootstrap(req);
      if (humanBootstrap) {
        return res.json(humanBootstrap);
      }

      const { workstationToken, displayToken } = parseDeviceTokens(req);
      const workstationBootstrap = await getWorkstationBootstrap(
        req,
        workstationToken,
      );
      if (workstationBootstrap) {
        return res.json(workstationBootstrap);
      }

      const displayBootstrap = await getDisplayBootstrap(req, displayToken);
      if (displayBootstrap) {
        return res.json(displayBootstrap);
      }

      logAuthEvent("warn", "auth.me.unauthenticated", {
        hadSession: Boolean(req.session?.auth),
        sessionKind: req.session?.auth?.sessionKind || null,
        hasWorkstationToken: Boolean(workstationToken),
        hasDisplayToken: Boolean(displayToken),
      });

      return res.json({
        authenticated: false,
        sessionKind: null,
        csrfToken: null,
        firebaseAdminConfigured: authRuntimeInfo.hasFirebaseAdmin,
      });
    } catch (error) {
      logAuthEvent("error", "auth.me.error", { message: error.message });
      const failure = authorizationHttpFailure(error);
      return res.status(failure.statusCode).json({
        errorMessage: failure.message,
        code: failure.code,
      });
    }
  },

  async handleResendWebhook(req, res) {
    try {
      const deliveryId = String(req.headers["svix-id"] || "").trim();
      if (!deliveryId) {
        throw httpError(400, "Webhook delivery ID is required.");
      }

      const event = verifyResendWebhook(req);

      const recipient = Array.isArray(event.data?.to)
        ? event.data.to[0] || ""
        : "";
      const tags = event.data?.tags || {};

      const recordedEvent = await addWebhookDeliveryEvent(deliveryId, {
        type: "email_webhook_received",
        provider: "resend",
        webhookDeliveryId: deliveryId,
        webhookEventType: event.type,
        emailId: event.data?.email_id || null,
        churchId: tags.churchId || null,
        userId: tags.userId || tags.requesterUid || null,
        inviteId: tags.inviteId || null,
        requestId: tags.requestId || null,
        recipient,
        tags,
        providerCreatedAt: event.created_at,
        details: resendWebhookEventDetails(event),
      });

      if (!recordedEvent) {
        return res.status(200).json({ success: true, duplicate: true });
      }

      if (
        event.type === "email.bounced" ||
        event.type === "email.failed" ||
        event.type === "email.complained" ||
        event.type === "email.suppressed"
      ) {
        logAuthEvent("warn", "email.webhook.issue", {
          provider: "resend",
          webhookDeliveryId: deliveryId,
          webhookEventType: event.type,
          emailId: event.data?.email_id || null,
          recipient,
          tags,
        });
      }

      return res.status(200).json({ success: true });
    } catch (error) {
      logAuthEvent("warn", "email.webhook.error", {
        message: error.message,
        deliveryId: String(req.headers["svix-id"] || ""),
      });
      return res.status(error.statusCode || 400).json({
        success: false,
        errorMessage: error.message || "Could not process webhook",
      });
    }
  },

  async createSharedDataToken(req, res) {
    try {
      const bootstrap = await resolveRequestBootstrap(req);
      if (!bootstrap?.authenticated || !bootstrap.database) {
        throw httpError(401, "Authentication required");
      }

      const credentialResolution = req[HUMAN_CREDENTIAL_RESOLUTION];
      let tokenBootstrap = bootstrap;
      let clientInstanceId = req.headers?.["x-worshipsync-instance-id"];
      if (Array.isArray(clientInstanceId)) clientInstanceId = clientInstanceId[0];
      const hardenedIssuance = isHardenedRealtimeAuthorizationEnabled();
      let applicationCredentialClaims = null;
      const issuanceFenceScopes = [];
      if (hardenedIssuance && bootstrap.sessionKind === SESSION_KIND_HUMAN) {
        const resolution = credentialResolution;
        const db = requireFirestore();
        if (!resolution?.id || !resolution.rawToken || !db) {
          throw authorizationStateUnavailable();
        }
        const credentialSnapshot = await db.collection(COLLECTIONS.humanApiCredentials)
          .doc(resolution.id)
          .get();
        if (!credentialSnapshot.exists) throw httpError(401, "Authentication required.");
        const credential = { id: credentialSnapshot.id, ...credentialSnapshot.data() };
        if (
          credential.credentialHash !== hashValue(resolution.rawToken) ||
          credential.revokedAt || credential.pendingHandover ||
          !humanApiCredentialWithinTtl(credential) ||
          credential.userId !== bootstrap.user?.uid ||
          credential.churchId !== bootstrap.churchId
        ) {
          throw httpError(401, "Authentication required.");
        }
        if (
          !credential.applicationCredentialId ||
          !Number.isSafeInteger(credential.authorizationRevision) ||
          credential.authorizationRevision < 1
        ) {
          throw authorizationStateUnavailable();
        }
        const membershipId = bootstrap.membership?.membershipId;
        const membership = membershipId
          ? await getDoc(COLLECTIONS.memberships, membershipId)
          : null;
        if (
          !membership || membership.status !== "active" ||
          membership.churchId !== bootstrap.churchId ||
          membership.userId !== bootstrap.user?.uid
        ) {
          throw httpError(403, "Current membership access is not available.");
        }
        if (!Number.isSafeInteger(membership.permissionsRevision) || membership.permissionsRevision < 1) {
          throw authorizationStateUnavailable();
        }
        const membershipEvent = membershipAuthorizationOutboxEvent(membership);
        const credentialEvent = applicationCredentialAuthorizationOutboxEvent(credential);
        const authorizationEvents = [membershipEvent, credentialEvent];
        await Promise.all(authorizationEvents.map(ensureAuthorizationRecordReady));
        const currentChurch = await getChurchById(bootstrap.churchId);
        if (
          !currentChurch ||
          currentChurch.contentDatabaseKey !== bootstrap.database
        ) {
          throw authorizationStateUnavailable();
        }
        if (!credential.deviceId) throw authorizationStateUnavailable();
        const trustedDevice = await ensureTrustedDeviceAuthorizationReady({
          userId: credential.userId,
          deviceId: credential.deviceId,
          churchId: credential.churchId,
        });
        if (bootstrap.device?.deviceId !== credential.deviceId) {
          throw httpError(401, "Authentication required.");
        }
        issuanceFenceScopes.push(
          { kind: "membership", churchId: bootstrap.churchId, subjectId: membership.membershipId },
          {
            kind: "applicationCredential",
            churchId: credential.churchId,
            subjectId: credential.applicationCredentialId,
            documentId: credential.id,
          },
          { kind: "trustedDevice", churchId: credential.churchId, subjectId: credential.deviceId },
        );
        tokenBootstrap = await buildHumanBootstrap({
          req,
          user: bootstrap.user,
          church: currentChurch,
          membership,
          device: trustedDevice,
          authorizationCredential: credential,
          trustedDeviceRevision: trustedDevice.authorizationRevision,
          profileDisplayName: bootstrap.user?.displayName || "",
          csrfToken: credential.csrfToken,
        });
        applicationCredentialClaims = {
          applicationCredentialId: credential.applicationCredentialId,
          applicationCredentialRevision: applicationCredentialAuthorizationRevision(credential),
          deviceId: credential.deviceId,
          trustedDeviceId: credential.deviceId,
          trustedDeviceRevision: trustedDevice.authorizationRevision,
        };
      } else if (
        hardenedIssuance &&
        (bootstrap.sessionKind === SESSION_KIND_WORKSTATION || bootstrap.sessionKind === SESSION_KIND_DISPLAY)
      ) {
        const collectionName = bootstrap.sessionKind === SESSION_KIND_WORKSTATION
          ? COLLECTIONS.workstationDevices
          : COLLECTIONS.displayDevices;
        const deviceId = bootstrap.device?.deviceId;
        const device = deviceId ? await getDoc(collectionName, deviceId) : null;
        if (
          !device || device.status !== "active" || device.revokedAt ||
          device.churchId !== bootstrap.churchId
        ) {
          throw httpError(401, "Authentication required.");
        }
        if (
          !Number.isSafeInteger(device.deviceRevision) || device.deviceRevision < 1 ||
          device.authUid !== buildRealtimeAuthUid({ sessionKind: bootstrap.sessionKind, deviceId })
        ) {
          throw authorizationStateUnavailable();
        }
        await ensureAuthorizationRecordReady(deviceAuthorizationOutboxEvent(deviceId, device));
        issuanceFenceScopes.push({ kind: "device", churchId: device.churchId, subjectId: deviceId, collectionName });
        const currentChurch = await getChurchById(bootstrap.churchId);
        if (
          !currentChurch ||
          currentChurch.contentDatabaseKey !== bootstrap.database
        ) {
          throw authorizationStateUnavailable();
        }
        tokenBootstrap = bootstrap.sessionKind === SESSION_KIND_WORKSTATION
          ? buildWorkstationBootstrap({
              req,
              church: currentChurch,
              workstation: { deviceId, ...device },
            })
          : buildDisplayBootstrap({
              church: currentChurch,
              display: { deviceId, ...device },
            });
      }

      const instanceId = deriveRealtimeInstanceId({
        clientInstanceId,
        churchId: tokenBootstrap.churchId,
        sessionKind: tokenBootstrap.sessionKind,
        userId: tokenBootstrap.user?.uid || null,
        applicationCredentialId: hardenedIssuance
          ? applicationCredentialClaims?.applicationCredentialId || null
          : credentialResolution?.credential?.applicationCredentialId || null,
        applicationCredentialRevision: tokenBootstrap.authorizationScope?.applicationCredentialRevision ??
          applicationCredentialClaims?.applicationCredentialRevision ?? null,
        trustedDeviceRevision: tokenBootstrap.authorizationScope?.trustedDeviceRevision ??
          applicationCredentialClaims?.trustedDeviceRevision ?? null,
        deviceId: tokenBootstrap.device?.deviceId || null,
        deviceRevision: tokenBootstrap.authorizationScope?.deviceRevision ??
          tokenBootstrap.device?.deviceRevision ?? null,
        outputId: tokenBootstrap.device?.outputId || null,
      });
      await restrictiveAuthorizationFences.assertClear(issuanceFenceScopes);
      const auth = requireFirebaseAdmin();
      const uid = buildRealtimeAuthUid({
        sessionKind: tokenBootstrap.sessionKind,
        userId: tokenBootstrap.user?.uid || null,
        applicationCredentialId: hardenedIssuance
          ? applicationCredentialClaims?.applicationCredentialId || null
          : null,
        deviceId: tokenBootstrap.device?.deviceId || null,
      });

      const token = await auth.createCustomToken(uid, {
        worshipsyncRealtime: true,
        sessionKind: tokenBootstrap.sessionKind,
        churchId: tokenBootstrap.churchId || null,
        database: tokenBootstrap.database,
        appAccess: tokenBootstrap.appAccess || "view",
        ...buildSharedDataWriteClaims(tokenBootstrap),
        role: tokenBootstrap.role || null,
        ...(tokenBootstrap.sessionKind === SESSION_KIND_HUMAN
          ? {
              membershipId: tokenBootstrap.membership?.membershipId || null,
              permissionsRevision: tokenBootstrap.membership?.permissionsRevision ?? null,
              ...(hardenedIssuance
                ? { principalUserId: tokenBootstrap.user?.uid || null }
                : {}),
            }
          : {}),
        deviceId: tokenBootstrap.device?.deviceId || null,
        deviceRevision: tokenBootstrap.device?.deviceRevision ?? null,
        outputId: tokenBootstrap.device?.outputId || null,
        instanceId,
        ...(applicationCredentialClaims || {}),
      });

      // A credential or trusted device can be revoked while Firebase signs the
      // token. Recheck the authoritative rows after signing and before returning
      // it so a request cannot hand a newly revoked identity to the client.
      if (hardenedIssuance && tokenBootstrap.sessionKind === SESSION_KIND_HUMAN) {
        await assertHardenedHumanTokenAuthorityIsCurrent({
          db: requireFirestore(),
          resolution: credentialResolution,
          userId: tokenBootstrap.user?.uid,
          churchId: tokenBootstrap.churchId,
          membership: tokenBootstrap.membership,
          credentialClaims: applicationCredentialClaims,
          trustedDevice: {
            deviceId: tokenBootstrap.device?.deviceId,
            authorizationRevision: tokenBootstrap.authorizationScope?.trustedDeviceRevision,
          },
        });
      } else if (
        hardenedIssuance &&
        (tokenBootstrap.sessionKind === SESSION_KIND_WORKSTATION || tokenBootstrap.sessionKind === SESSION_KIND_DISPLAY)
      ) {
        await assertHardenedDeviceTokenAuthorityIsCurrent({
          db: requireFirestore(),
          collectionName: tokenBootstrap.sessionKind === SESSION_KIND_WORKSTATION
            ? COLLECTIONS.workstationDevices : COLLECTIONS.displayDevices,
          deviceId: tokenBootstrap.device?.deviceId,
          churchId: tokenBootstrap.churchId,
          deviceRevision: tokenBootstrap.device?.deviceRevision,
          authUid: buildRealtimeAuthUid({
            sessionKind: tokenBootstrap.sessionKind,
            deviceId: tokenBootstrap.device?.deviceId,
          }),
          outputId: tokenBootstrap.device?.outputId,
        });
      }
      await restrictiveAuthorizationFences.assertClear(issuanceFenceScopes);

      setNoStoreHeaders(res);
      return res.json({
        success: true,
        token,
        database: tokenBootstrap.database,
        instanceId,
      });
    } catch (error) {
      setNoStoreHeaders(res);
      logAuthEvent("warn", "shared-data-token.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        ...(error.code === "AUTHORIZATION_UNAVAILABLE" ? { code: error.code } : {}),
        errorMessage: error.message || "Could not prepare live data access",
      });
    }
  },

  async createChurchAccount(req, res) {
    try {
      enforceRateLimit({
        scope: "church-create",
        key: getClientIp(req),
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const {
        churchName,
        adminName,
        idToken,
        deviceLabel,
        platform,
        provisioningAttemptId,
      } = req.body || {};
      if (!churchName || !adminName || !idToken) {
        throw httpError(
          400,
          "Church name, admin name, and identity token are required.",
        );
      }

      const verified = await verifyIdToken(idToken);
      const email = normalizeEmail(verified.email);
      if (!verified.uid || !email) {
        throw httpError(400, "A verified account email is required to create a church.");
      }
      const churchId = churchIdForProvisioningAttempt(
        verified.uid,
        email,
        provisioningAttemptId,
      );
      return await withChurchCreationQueue(email, async () => {
      const attemptIdHash = hashValue(String(provisioningAttemptId || `legacy:${verified.uid}`).toLowerCase());
      const provisioningAttempt = {
        churchId,
        uid: verified.uid,
        normalizedEmail: email,
        attemptIdHash,
        churchName: churchName.trim(),
        status: "provisioning",
        contentDatabaseReady: false,
        initialOutlineReady: false,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };

      // Reject any existing church/membership before profile, Auth, CouchDB,
      // or Firestore creation writes can run. Only a committed, owner-bound
      // attempt is eligible for the email-verification retry path.
      const db = requireFirestore();
      const existingChurch = await getChurchById(churchId);
      const existingAttempt = await getDoc(COLLECTIONS.churchCreationAttempts, churchId);
      if (existingAttempt && (existingAttempt.uid !== verified.uid ||
          existingAttempt.normalizedEmail !== email || existingAttempt.attemptIdHash !== attemptIdHash)) {
        throw httpError(409, "This registration attempt belongs to another account.");
      }
      if (existingChurch) {
        const existingMembership = await getMembershipForUser(verified.uid, churchId);
        if (existingAttempt?.status !== "committed" || !existingMembership ||
            existingMembership.status !== "active" || existingChurch.createdByUid !== verified.uid ||
            normalizeEmail(existingChurch.recoveryEmail) !== email) {
          throw httpError(409, "A church already exists for this registration attempt.");
        }
        const user = await getUserByUid(verified.uid);
        if (!user) throw httpError(409, "The completed registration is missing its user profile.");
        const pending = await createEmailChallenge({
          user,
          church: existingChurch,
          membership: existingMembership,
          fingerprintHash: readDeviceFingerprint(req.body),
          deviceLabel,
          platformType: platform,
        });
        return res.json({ success: true, churchId, ...pending });
      }

      const sameEmailUsers = [
        ...await queryDocs(COLLECTIONS.users, [{ field: "normalizedEmail", value: email }], { limit: 50 }),
        ...await queryDocs(COLLECTIONS.users, [{ field: "email", value: email }], { limit: 50 }),
      ];
      for (const priorUser of new Map(sameEmailUsers.map(item => [item.uid || item.id, item])).values()) {
        const priorUid = priorUser.uid || priorUser.id;
        if (priorUid !== verified.uid && await getMembershipForUser(priorUid)) {
          throw httpError(409, "This email address already belongs to a church.");
        }
      }
      const emailAttempts = await queryDocs(COLLECTIONS.churchCreationAttempts,
        [{ field: "normalizedEmail", value: email }], { limit: 50 });
      if (emailAttempts.some(attempt => attempt.uid !== verified.uid && attempt.status !== "abandoned")) {
        throw httpError(409, "This email address already has a church registration in progress.");
      }

      const existingMembership = await getMembershipForUser(verified.uid);
      if (existingMembership) {
        throw httpError(409, "This account already belongs to a church.");
      }
      if (db) {
        await db.runTransaction(async (transaction) => {
          const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
          const attemptRef = db.collection(COLLECTIONS.churchCreationAttempts).doc(churchId);
          const membershipQuery = db.collection(COLLECTIONS.memberships)
            .where("userId", "==", verified.uid).where("status", "==", "active").limit(1);
          const [churchSnapshot, attemptSnapshot, memberships, usersByEmail, attemptsByEmail] = await Promise.all([
            transaction.get(churchRef), transaction.get(attemptRef), transaction.get(membershipQuery),
            transaction.get(db.collection(COLLECTIONS.users).where("normalizedEmail", "==", email).limit(50)),
            transaction.get(db.collection(COLLECTIONS.churchCreationAttempts)
              .where("normalizedEmail", "==", email).limit(50)),
          ]);
          if (churchSnapshot.exists) throw httpError(409, "A church already exists for this registration attempt.");
          if (!memberships.empty) throw httpError(409, "This account already belongs to a church.");
          if (attemptsByEmail.docs.some(doc => doc.id !== churchId && doc.get("uid") !== verified.uid && doc.get("status") !== "abandoned")) {
            throw httpError(409, "This email address already has a church registration in progress.");
          }
          const priorUsers = usersByEmail.docs.filter(doc => doc.id !== verified.uid);
          const priorMemberships = await Promise.all(priorUsers.map(doc => transaction.get(
            db.collection(COLLECTIONS.memberships).where("userId", "==", doc.id)
              .where("status", "==", "active").limit(1),
          )));
          if (priorMemberships.some(result => !result.empty)) {
            throw httpError(409, "This email address already belongs to a church.");
          }
          if (attemptSnapshot.exists) {
            const stored = attemptSnapshot.data();
            if (stored.uid !== verified.uid || stored.normalizedEmail !== email || stored.attemptIdHash !== attemptIdHash) {
              throw httpError(409, "This registration attempt belongs to another account.");
            }
            transaction.set(attemptRef, { ...stored, churchName: churchName.trim(), updatedAt: nowIso() });
          } else {
            transaction.create(attemptRef, provisioningAttempt);
          }
        });
      } else {
        const stored = await getDoc(COLLECTIONS.churchCreationAttempts, churchId);
        if (stored && (stored.uid !== verified.uid || stored.normalizedEmail !== email || stored.attemptIdHash !== attemptIdHash)) {
          throw httpError(409, "This registration attempt belongs to another account.");
        }
        if (!stored) await setDoc(COLLECTIONS.churchCreationAttempts, churchId, provisioningAttempt);
      }

      const user = await upsertProfileFromVerifiedToken(verified, adminName);
      const auth = requireFirebaseAdmin();
      if ((verified.name || "") !== adminName.trim()) {
        await auth.updateUser(verified.uid, { displayName: adminName.trim() });
      }

      const { church, membership } = await createChurchWithRootAdmin({
        uid: verified.uid,
        email,
        displayName: adminName.trim(),
        churchName: churchName.trim(),
        churchId,
        provisioningAttempt,
      });

      const pending = await createEmailChallenge({
        user,
        church,
        membership,
        fingerprintHash: readDeviceFingerprint(req.body),
        deviceLabel,
        platformType: platform,
      });

      await addSecurityEvent({
        type: "church_created",
        churchId: church.churchId,
        userId: user.uid,
      });

      return res.json({
        success: true,
        churchId: church.churchId,
        ...pending,
      });
      });
    } catch (error) {
      logAuthEvent("error", "church.create.error", { message: error.message });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not create church account",
      });
    }
  },

  async createHumanSession(req, res) {
    try {
      enforceRateLimit({
        scope: "login",
        key: `${getClientIp(req)}:${hashValue(req.body?.idToken || "")}`,
        limit: 10,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const { idToken, deviceLabel, platform, requestNewCode } = req.body || {};
      if (!idToken) {
        throw httpError(400, "Identity token is required.");
      }

      const verified = await verifyIdToken(idToken);
      const user = await upsertProfileFromVerifiedToken(verified);
      const { church, membership } = await getHumanContext({
        uid: verified.uid,
      });
      const signInDecision = await resolveHumanSignInDecision({
        user,
        church,
        membership,
        fingerprintHash: readDeviceFingerprint(req.body),
        deviceLabel,
        platformType: platform,
        requestNewCode,
      });

      if (signInDecision.type === "trusted_device") {
        const bootstrap = await establishHumanSession({
          req,
          user,
          church,
          membership,
          device: signInDecision.trustedDevice,
        });
        await addSecurityEvent({
          type: "human_login_trusted_device",
          churchId: church.churchId,
          userId: user.uid,
          deviceId: signInDecision.trustedDevice.deviceId,
        });
        return res.json(
          await appendHumanApiToken(
            req,
            res,
            { success: true, bootstrap },
            {
              user,
              church,
              device: signInDecision.trustedDevice,
            },
          ),
        );
      }

      if (signInDecision.type === "requires_email_code") {
        return res.json({
          success: true,
          requiresEmailCode: true,
          pendingAuthId: signInDecision.pendingAuthId,
          verificationEmail: signInDecision.verificationEmail,
        });
      }

      if (signInDecision.type === "no_new_code") {
        return res.json({
          success: true,
          requiresEmailCode: false,
        });
      }
      throw httpError(500, "Could not sign in");
    } catch (error) {
      logAuthEvent("warn", "auth.session.error", { message: error.message });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not sign in",
      });
    }
  },

  async startDesktopAuth(req, res) {
    try {
      enforceRateLimit({
        scope: "desktop-auth-start",
        key: `${getClientIp(req)}:${readDeviceFingerprint(req.body)}`,
        limit: 8,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const provider = normalizeDesktopAuthProvider(req.body?.provider);
      if (!provider) {
        throw httpError(400, "A valid desktop sign-in provider is required.");
      }

      const desktopAuthId = createId("desktop_auth");
      const desktopAuthSecret = randomSecret(24);
      const expiresAt = new Date(
        Date.now() + DESKTOP_AUTH_TTL_MS,
      ).toISOString();
      await setDoc(COLLECTIONS.desktopAuthRequests, desktopAuthId, {
        provider,
        status: DESKTOP_AUTH_STATUS_PENDING,
        secretHash: hashValue(desktopAuthSecret),
        fingerprintHash: readDeviceFingerprint(req.body),
        deviceId: String(req.body?.deviceId || "").trim(),
        deviceLabel: String(req.body?.deviceLabel || "").trim(),
        platformType: String(req.body?.platform || "").trim(),
        userAgent: String(req.body?.userAgent || "").trim(),
        requestedPath: String(req.body?.requestedPath || "").trim(),
        pendingAuthId: null,
        userId: null,
        churchId: null,
        membershipId: null,
        trustedDeviceId: null,
        exchangeCodeHash: null,
        exchangeCodeExpiresAt: null,
        exchangeCodePlaintext: null,
        createdAt: nowIso(),
        expiresAt,
        ttlExpireAt: desktopAuthTtlExpireAtActive(expiresAt),
        completedAt: null,
        expiredAt: null,
        failedAt: null,
      });

      return res.json({
        success: true,
        desktopAuthId,
        desktopAuthSecret,
        browserUrl: buildDesktopAuthBrowserUrl({ desktopAuthId, provider }),
        expiresAt,
        pollIntervalMs: DESKTOP_AUTH_POLL_INTERVAL_MS,
      });
    } catch (error) {
      logAuthEvent("warn", "desktop-auth.start.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not start desktop sign-in",
      });
    }
  },

  async completeDesktopAuth(req, res) {
    const desktopAuthId = String(req.body?.desktopAuthId || "").trim();
    try {
      enforceRateLimit({
        scope: "desktop-auth-complete",
        key: `${getClientIp(req)}:${req.body?.desktopAuthId || "unknown"}`,
        limit: 12,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const idToken = String(req.body?.idToken || "").trim();
      if (!desktopAuthId || !idToken) {
        throw httpError(
          400,
          "Desktop sign-in request and identity token are required.",
        );
      }

      const request = await expireDesktopAuthRequestIfNeeded(
        await getDoc(COLLECTIONS.desktopAuthRequests, desktopAuthId),
      );
      if (!request) {
        throw httpError(
          404,
          "This desktop sign-in request was not found. Start again in WorshipSync.",
        );
      }
      if (request.status === DESKTOP_AUTH_STATUS_EXPIRED) {
        throw httpError(
          400,
          "This desktop sign-in request expired. Start again in WorshipSync.",
        );
      }
      if (request.status === DESKTOP_AUTH_STATUS_COMPLETED) {
        return res.json({ success: true, status: request.status });
      }

      const verified = await verifyIdToken(idToken);
      const user = await upsertProfileFromVerifiedToken(verified);
      if (request.userId && request.userId !== user.uid) {
        throw httpError(
          409,
          "This desktop sign-in request is already in use. Start again in WorshipSync.",
        );
      }
      const { church, membership } = await getHumanContext({
        uid: verified.uid,
      });
      const signInDecision = await resolveHumanSignInDecision({
        user,
        church,
        membership,
        fingerprintHash: request.fingerprintHash,
        deviceLabel: request.deviceLabel,
        platformType: request.platformType,
        requestNewCode: true,
      });

      if (signInDecision.type === "trusted_device") {
        await setDoc(
          COLLECTIONS.desktopAuthRequests,
          desktopAuthId,
          {
            status: DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE,
            userId: user.uid,
            churchId: church.churchId,
            membershipId: membership.membershipId,
            trustedDeviceId: signInDecision.trustedDevice.deviceId,
            pendingAuthId: null,
            exchangeCodeHash: null,
            exchangeCodeExpiresAt: null,
            exchangeCodePlaintext: null,
            completedBrowserAt: nowIso(),
            ttlExpireAt: desktopAuthTtlExpireAtActive(request.expiresAt),
          },
          { merge: true },
        );
        return res.json({
          success: true,
          status: DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE,
        });
      }

      if (signInDecision.type === "requires_email_code") {
        await setDoc(
          COLLECTIONS.desktopAuthRequests,
          desktopAuthId,
          {
            status: DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE,
            userId: user.uid,
            churchId: church.churchId,
            membershipId: membership.membershipId,
            trustedDeviceId: null,
            pendingAuthId: signInDecision.pendingAuthId,
            exchangeCodeHash: null,
            exchangeCodeExpiresAt: null,
            exchangeCodePlaintext: null,
            ttlExpireAt: desktopAuthTtlExpireAtActive(request.expiresAt),
          },
          { merge: true },
        );
        await setDoc(
          COLLECTIONS.emailCodeChallenges,
          signInDecision.pendingAuthId,
          { desktopAuthId },
          { merge: true },
        );
        return res.json({
          success: true,
          status: DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE,
          pendingAuthId: signInDecision.pendingAuthId,
          verificationEmail: signInDecision.verificationEmail,
        });
      }

      throw httpError(500, "Could not complete desktop sign-in.");
    } catch (error) {
      try {
        if (desktopAuthId) {
          const request = await getDoc(
            COLLECTIONS.desktopAuthRequests,
            desktopAuthId,
          );
          if (
            request &&
            request.status !== DESKTOP_AUTH_STATUS_COMPLETED &&
            request.status !== DESKTOP_AUTH_STATUS_EXPIRED
          ) {
            await setDoc(
              COLLECTIONS.desktopAuthRequests,
              desktopAuthId,
              {
                status: DESKTOP_AUTH_STATUS_FAILED,
                failedAt: nowIso(),
                exchangeCodeHash: null,
                exchangeCodeExpiresAt: null,
                exchangeCodePlaintext: null,
                ttlExpireAt: desktopAuthTtlExpireAtAfterTerminal(),
              },
              { merge: true },
            );
          }
        }
      } catch (markFailedError) {
        logAuthEvent("warn", "desktop-auth.complete.mark-failed.error", {
          message: markFailedError.message,
        });
      }
      logAuthEvent("warn", "desktop-auth.complete.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not complete desktop sign-in",
      });
    }
  },

  async getDesktopAuthStatus(req, res) {
    try {
      const desktopAuthId = String(req.body?.desktopAuthId || "").trim();
      const desktopAuthSecret = String(
        req.body?.desktopAuthSecret || "",
      ).trim();
      if (!desktopAuthId || !desktopAuthSecret) {
        throw httpError(
          400,
          "Desktop sign-in request and secret are required.",
        );
      }

      const request = await readDesktopAuthRequestForSecret({
        desktopAuthId,
        desktopAuthSecret,
      });

      if (request.status === DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE) {
        const { exchangeCode, exchangeCodeExpiresAt } =
          await issueDesktopAuthExchangeCode(desktopAuthId);
        return res.json({
          success: true,
          status: DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE,
          exchangeCode,
          exchangeCodeExpiresAt,
        });
      }

      if (request.status === DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE) {
        const user = request.userId ? await getUserByUid(request.userId) : null;
        return res.json({
          success: true,
          status: DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE,
          pendingAuthId: request.pendingAuthId || null,
          verificationEmail: user ? resolveVerificationEmail(user) : null,
        });
      }

      return res.json({
        success: true,
        status: request.status || DESKTOP_AUTH_STATUS_PENDING,
      });
    } catch (error) {
      logAuthEvent("warn", "desktop-auth.status.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not load desktop sign-in status",
      });
    }
  },

  async exchangeDesktopAuth(req, res) {
    try {
      enforceRateLimit({
        scope: "desktop-auth-exchange",
        key: `${getClientIp(req)}:${req.body?.desktopAuthId || "unknown"}`,
        limit: 20,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const desktopAuthId = String(req.body?.desktopAuthId || "").trim();
      const desktopAuthSecret = String(
        req.body?.desktopAuthSecret || "",
      ).trim();
      const exchangeCode = String(req.body?.exchangeCode || "").trim();
      if (!desktopAuthId || !desktopAuthSecret || !exchangeCode) {
        throw httpError(
          400,
          "Desktop sign-in request, secret, and exchange code are required.",
        );
      }

      const request = await readDesktopAuthRequestForSecret({
        desktopAuthId,
        desktopAuthSecret,
      });
      if (request.status !== DESKTOP_AUTH_STATUS_AWAITING_EXCHANGE) {
        throw httpError(
          409,
          "This desktop sign-in request is not ready to finish. Return to your browser and try again.",
        );
      }
      const exchangeExpiresAt = request.exchangeCodeExpiresAt
        ? new Date(request.exchangeCodeExpiresAt).getTime()
        : 0;
      if (
        !request.exchangeCodeHash ||
        exchangeExpiresAt <= Date.now() ||
        request.exchangeCodeHash !== hashValue(exchangeCode)
      ) {
        throw httpError(
          409,
          "This desktop sign-in confirmation expired. Return to your browser and try again.",
        );
      }

      const trustedDevice = request.trustedDeviceId
        ? await getDoc(COLLECTIONS.trustedHumanDevices, request.trustedDeviceId)
        : null;
      if (!trustedDevice || trustedDevice.revokedAt) {
        throw httpError(
          409,
          "This trusted device is no longer available. Sign in again to continue.",
        );
      }

      const { user, church, membership } = await getHumanContext({
        uid: request.userId,
        churchId: request.churchId,
      });
      const bootstrap = await establishHumanSession({
        req,
        user,
        church,
        membership,
        device: {
          deviceId: trustedDevice.id,
          ...trustedDevice,
        },
      });
      await setDoc(
        COLLECTIONS.desktopAuthRequests,
        desktopAuthId,
        {
          status: DESKTOP_AUTH_STATUS_COMPLETED,
          secretHash: null,
          exchangeCodeHash: null,
          exchangeCodeExpiresAt: null,
          exchangeCodePlaintext: null,
          completedAt: nowIso(),
          ttlExpireAt: desktopAuthTtlExpireAtAfterTerminal(),
        },
        { merge: true },
      );
      return res.json(
        await appendHumanApiToken(
          req,
          res,
          { success: true, bootstrap },
          {
            user,
            church,
            device: {
              deviceId: trustedDevice.id,
              ...trustedDevice,
            },
          },
        ),
      );
    } catch (error) {
      logAuthEvent("warn", "desktop-auth.exchange.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not finish desktop sign-in",
      });
    }
  },

  async getEmailCodeHint(req, res) {
    try {
      enforceRateLimit({
        scope: "email-code-hint",
        key: `${getClientIp(req)}:${req.body?.pendingAuthId || "unknown"}`,
        limit: 20,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const pendingAuthId = String(req.body?.pendingAuthId || "").trim();
      if (!pendingAuthId) {
        throw httpError(400, "Pending sign-in is required.");
      }

      const verificationEmail =
        await getVerificationEmailForChallenge(pendingAuthId);
      if (!verificationEmail) {
        throw httpError(400, "Please sign in again.");
      }

      return res.json({ success: true, verificationEmail });
    } catch (error) {
      logAuthEvent("warn", "auth.email-code-hint.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not load verification details",
      });
    }
  },

  async resendEmailCode(req, res) {
    try {
      const {
        idToken,
        pendingAuthId,
        deviceLabel,
        platform,
        desktopAuthId,
        desktopAuthSecret,
      } = req.body || {};
      const desktopAuthIdTrim = String(desktopAuthId || "").trim();
      const desktopAuthSecretTrim = String(desktopAuthSecret || "").trim();
      const hasDesktopHandshake =
        Boolean(desktopAuthIdTrim) && Boolean(desktopAuthSecretTrim);

      enforceRateLimit({
        scope: "resend-email-code",
        key: hasDesktopHandshake
          ? `${getClientIp(req)}:desktop:${desktopAuthIdTrim}`
          : `${getClientIp(req)}:${hashValue(req.body?.idToken || "")}`,
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      if (!idToken && !hasDesktopHandshake) {
        throw httpError(400, "Identity token is required.");
      }

      if (hasDesktopHandshake) {
        const desktopRequest = await readDesktopAuthRequestForSecret({
          desktopAuthId: desktopAuthIdTrim,
          desktopAuthSecret: desktopAuthSecretTrim,
        });
        if (desktopRequest.status !== DESKTOP_AUTH_STATUS_REQUIRES_EMAIL_CODE) {
          throw httpError(
            400,
            "This desktop sign-in request is not waiting for a verification code.",
          );
        }
        const resolvedPendingId =
          String(pendingAuthId || "").trim() ||
          String(desktopRequest.pendingAuthId || "").trim();
        if (!resolvedPendingId) {
          throw httpError(400, "Pending sign-in is required.");
        }
        if (
          desktopRequest.pendingAuthId &&
          desktopRequest.pendingAuthId !== resolvedPendingId
        ) {
          throw httpError(
            400,
            "That verification request does not match this desktop sign-in.",
          );
        }
        const fingerprintHash = readDeviceFingerprint(req.body);
        if (fingerprintHash !== desktopRequest.fingerprintHash) {
          throw httpError(403, "Please sign in again.");
        }
        const storedUser = await getDoc(
          COLLECTIONS.users,
          desktopRequest.userId,
        );
        if (!storedUser) {
          throw httpError(400, "Could not load this account.");
        }
        const user = {
          uid: storedUser.id || desktopRequest.userId,
          ...storedUser,
        };
        const { church, membership } = await getHumanContext({
          uid: user.uid,
          churchId: desktopRequest.churchId,
        });
        const trustedDevice = await getTrustedHumanDeviceByFingerprint({
          userId: user.uid,
          fingerprintHash,
        });
        if (trustedDevice) {
          await setDoc(
            COLLECTIONS.trustedHumanDevices,
            trustedDevice.deviceId,
            { lastSeenAt: nowIso() },
            { merge: true },
          );
          const bootstrap = await establishHumanSession({
            req,
            user,
            church,
            membership,
            device: trustedDevice,
          });
          await addSecurityEvent({
            type: "human_login_trusted_device",
            churchId: church.churchId,
            userId: user.uid,
            deviceId: trustedDevice.deviceId,
          });
          return res.json(
            await appendHumanApiToken(
              req,
              res,
              { success: true, bootstrap },
              { user, church, device: trustedDevice },
            ),
          );
        }
        const challenge = await getEmailChallenge(resolvedPendingId);
        if (
          challenge &&
          challenge.userId === user.uid &&
          challenge.fingerprintHash === fingerprintHash
        ) {
          await deleteDoc(COLLECTIONS.emailCodeChallenges, resolvedPendingId);
        }
        const pending = await createEmailChallenge({
          user,
          church,
          membership,
          fingerprintHash,
          deviceLabel,
          platformType: platform,
        });
        const nextPendingId = pending.pendingAuthId;
        await setDoc(
          COLLECTIONS.desktopAuthRequests,
          desktopAuthIdTrim,
          {
            pendingAuthId: nextPendingId,
            ttlExpireAt: desktopAuthTtlExpireAtActive(desktopRequest.expiresAt),
          },
          { merge: true },
        );
        await setDoc(
          COLLECTIONS.emailCodeChallenges,
          nextPendingId,
          { desktopAuthId: desktopAuthIdTrim },
          { merge: true },
        );
        return res.json({ success: true, ...pending });
      }

      const verified = await verifyIdToken(idToken);
      const user = await upsertProfileFromVerifiedToken(verified);
      const { church, membership } = await getHumanContext({
        uid: verified.uid,
      });
      const fingerprintHash = readDeviceFingerprint(req.body);

      const trustedDevice = await getTrustedHumanDeviceByFingerprint({
        userId: user.uid,
        fingerprintHash,
      });

      if (trustedDevice) {
        await setDoc(
          COLLECTIONS.trustedHumanDevices,
          trustedDevice.deviceId,
          { lastSeenAt: nowIso() },
          { merge: true },
        );
        const bootstrap = await establishHumanSession({
          req,
          user,
          church,
          membership,
          device: trustedDevice,
        });
        await addSecurityEvent({
          type: "human_login_trusted_device",
          churchId: church.churchId,
          userId: user.uid,
          deviceId: trustedDevice.deviceId,
        });
        return res.json(
          await appendHumanApiToken(
            req,
            res,
            { success: true, bootstrap },
            { user, church, device: trustedDevice },
          ),
        );
      }

      if (pendingAuthId) {
        const challenge = await getEmailChallenge(pendingAuthId);
        if (
          challenge &&
          challenge.userId === user.uid &&
          challenge.fingerprintHash === fingerprintHash
        ) {
          await deleteDoc(COLLECTIONS.emailCodeChallenges, pendingAuthId);
        }
      }

      const pending = await createEmailChallenge({
        user,
        church,
        membership,
        fingerprintHash,
        deviceLabel,
        platformType: platform,
      });
      return res.json({ success: true, ...pending });
    } catch (error) {
      logAuthEvent("warn", "auth.resend-email-code.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not resend the code",
      });
    }
  },

  async verifyEmailCode(req, res) {
    try {
      enforceRateLimit({
        scope: "verify-email-code",
        key: `${getClientIp(req)}:${req.body?.pendingAuthId || "unknown"}`,
        limit: 10,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      const { pendingAuthId, code, deviceLabel, platform } = req.body || {};
      if (!pendingAuthId || !code) {
        throw httpError(400, "Pending sign-in and code are required.");
      }

      const challenge = await getEmailChallenge(pendingAuthId);
      if (!challenge) {
        throw httpError(400, "Please sign in again.");
      }
      if (new Date(challenge.expiresAt).getTime() < Date.now()) {
        await deleteDoc(COLLECTIONS.emailCodeChallenges, pendingAuthId);
        throw httpError(
          400,
          "This code has expired. Request a new code to continue.",
        );
      }
      if (challenge.lockedAt) {
        throw httpError(400, "Please sign in again.");
      }
      if (challenge.codeHash !== hashValue(code)) {
        const { shouldLock } =
          await recordFailedEmailChallengeAttempt(challenge);
        if (shouldLock) {
          throw httpError(400, "Please sign in again.");
        }
        throw httpError(400, "That code is not valid.");
      }

      const { user, church, membership } = await getHumanContext({
        uid: challenge.userId,
        churchId: challenge.churchId,
      });
      const device = await createTrustedHumanDevice({
        userId: user.uid,
        fingerprintHash: challenge.fingerprintHash,
        label: deviceLabel || challenge.deviceLabel,
        platformType: platform || challenge.platformType,
      });
      await finalizeDesktopAuthAfterEmailVerification({ challenge });
      const bootstrap = await establishHumanSession({
        req,
        user,
        church,
        membership,
        device,
      });
      try {
        await deleteDoc(COLLECTIONS.emailCodeChallenges, pendingAuthId);
      } catch (deleteErr) {
        logAuthEvent("warn", "email-code.verify.delete-challenge.error", {
          message: deleteErr.message,
        });
        await destroySession(req);
        throw httpError(500, "Could not finish sign-in. Try again.");
      }

      await addSecurityEvent({
        type: "human_login_verified",
        churchId: church.churchId,
        userId: user.uid,
        deviceId: device.deviceId,
      });

      return res.json(
        await appendHumanApiToken(
          req,
          res,
          { success: true, bootstrap },
          { user, church, device },
        ),
      );
    } catch (error) {
      logAuthEvent("warn", "email-code.verify.error", {
        message: error.message,
      });
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not verify the sign-in code",
      });
    }
  },

  async logout(req, res) {
    try {
      await assertCsrf(req);
      const propagationEventIds = await revokeHumanApiCredentialByBearerHeader(req);
      await destroySession(req);
      res.clearCookie(sessionCookieName, {
        path: process.env.AUTH_COOKIE_PATH || "/",
        domain: process.env.AUTH_COOKIE_DOMAIN || undefined,
      });
      res.clearCookie(humanApiCredentialCookieName, {
        path: process.env.AUTH_COOKIE_PATH || "/",
        domain: process.env.AUTH_COOKIE_DOMAIN || undefined,
      });
      let propagationStatus = "not-applicable";
      if (propagationEventIds.length) {
        propagationStatus = "pending";
        try {
          const events = await Promise.all(propagationEventIds.map((eventId) =>
            getDoc(COLLECTIONS.authorizationOutbox, eventId)));
          propagationStatus = events.every((event) => event?.status === "delivered")
            ? "delivered"
            : "pending";
        } catch {
          // Firestore revocation and local logout already committed. Report the
          // cross-store delivery as pending when its current state is unknown.
        }
      }
      return res.json({
        success: true,
        authorizationPropagation: { status: propagationStatus },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message || "Could not sign out",
      }));
    }
  },

  async forgotPassword(req, res) {
    try {
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        throw httpError(400, "Email is required.");
      }
      enforceRateLimit({
        scope: "forgot-password",
        key: `${getClientIp(req)}:${email}`,
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });

      try {
        const auth = requireFirebaseAdmin();
        const resetLink = await auth.generatePasswordResetLink(email);
        const hostedResetUrl = buildResetUrlFromFirebaseLink(resetLink);
        const passwordResetEmail =
          await renderPasswordResetEmail(hostedResetUrl);
        await sendEmail({
          to: email,
          subject: "Reset your WorshipSync password",
          textBody: passwordResetEmail.text,
          htmlBody: passwordResetEmail.html,
          fromEmail: resendFromEmail,
          tags: {
            category: "password_reset",
          },
        });
      } catch (error) {
        logAuthEvent("warn", "forgot-password.generate-link.failed", {
          email,
          message: error.message,
        });
      }

      await addSecurityEvent({
        type: "forgot_password_requested",
        email,
      });

      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not start password reset",
      });
    }
  },

  /**
   * Public support form. No session required. Rate-limited by IP and reply
   * email. Honeypot fields succeed silently without sending mail.
   */
  async submitSupportContact(req, res) {
    try {
      if (isSupportHoneypotFilled(req.body)) {
        logAuthEvent("warn", "support.contact.honeypot", {
          ip: getClientIp(req),
        });
        return res.json({ success: true });
      }

      const parsed = parseSupportContactBody(req.body, normalizeEmail);
      if (!parsed.ok) {
        throw httpError(400, parsed.errorMessage);
      }

      const clientIp = getClientIp(req);
      enforceRateLimit({
        scope: "support-contact-ip",
        key: clientIp,
        limit: 3,
        windowMs: 15 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      enforceRateLimit({
        scope: "support-contact-email",
        key: parsed.email,
        limit: 3,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });

      if (!resendClient || !resendFromEmail) {
        throw httpError(
          503,
          "Support email is not available right now. Email support@worshipsync.net instead.",
        );
      }

      const inbox = resolveSupportInboxEmail();
      const emailContent = buildSupportContactEmail(parsed);
      await sendEmail({
        to: inbox,
        subject: emailContent.subject,
        textBody: emailContent.textBody,
        htmlBody: emailContent.htmlBody,
        replyTo: parsed.email,
        tags: {
          category: "support_contact",
        },
      });

      logAuthEvent("log", "support.contact.sent", {
        ip: clientIp,
        replyTo: parsed.email,
        hasChurchName: Boolean(parsed.churchName),
      });

      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not send your message.",
      });
    }
  },

  /** Public SMS consent form. No session required; no phone existence is disclosed. */
  async submitSmsConsent(req, res) {
    try {
      const churchId = String(
        req.params?.churchId || req.body?.churchId || "",
      ).trim();
      if (!churchId) {
        throw httpError(
          400,
          "Use the SMS opt-in link provided by your church.",
        );
      }
      const parsed = parseSmsConsentBody(req.body);
      if (!parsed.ok) {
        throw httpError(400, parsed.errorMessage);
      }

      const clientIp = getClientIp(req);
      enforceRateLimit({
        scope: "sms-consent-ip",
        key: clientIp,
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      enforceRateLimit({
        scope: "sms-consent-phone",
        key: `${churchId}:${hashValue(parsed.phoneNumber)}`,
        limit: 3,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });

      const { consentId, challenge, shouldSend } = await upsertSmsConsent(
        churchId,
        parsed.phoneNumber,
        parsed,
      );
      if (shouldSend && challenge) {
        const messagingConfig = await getDoc(
          COLLECTIONS.churchMessagingConfigs,
          churchId,
        );
        let delivery;
        try {
          delivery = await sendSmsConsentVerificationCode({
            phoneNumber: parsed.phoneNumber,
            code: challenge.code,
            challengeId: challenge.challengeId,
            config: messagingConfig,
          });
        } catch (deliveryError) {
          const message =
            deliveryError?.code === "sms_provider_not_configured"
              ? "SMS verification is not configured for this church yet. Please contact your church administrator."
              : "Could not send the verification text right now. Please try again later or contact your church administrator.";
          return res.status(deliveryError?.statusCode || 503).json({
            success: false,
            errorMessage: message,
          });
        }
        await markSmsConsentChallengeSent({
          consentId,
          challengeId: challenge.challengeId,
          provider: delivery?.provider,
          method: delivery?.method,
        });
      }
      await addSecurityEvent({
        type: "sms_consent_verification_requested",
        churchId,
        consentId,
        phoneHash: hashValue(parsed.phoneNumber),
        source: "web_form",
        consentVersion: SMS_CONSENT_VERSION,
      });

      return res.json({
        success: true,
        verificationRequired: true,
        challengeId: challenge.challengeId,
        cancellationToken: challenge.cancellationToken,
      });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        errorMessage:
          statusCode >= 500
            ? "Could not save your SMS consent right now. Please try again."
            : error.message || "Could not save your SMS consent.",
      });
    }
  },

  /** Public SMS consent verification. No session required; failures are generic. */
  async verifySmsConsent(req, res) {
    try {
      const churchId = String(
        req.params?.churchId || req.body?.churchId || "",
      ).trim();
      if (!churchId) {
        throw httpError(
          400,
          "Use the SMS opt-in link provided by your church.",
        );
      }
      const parsed = parseSmsConsentVerificationBody(req.body);
      if (!parsed.ok) throw httpError(400, parsed.errorMessage);
      enforceRateLimit({
        scope: "sms-consent-verify-ip",
        key: `${getClientIp(req)}:${hashValue(parsed.phoneNumber)}`,
        limit: 10,
        windowMs: 15 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      const result = await verifySmsConsent(
        churchId,
        parsed.phoneNumber,
        parsed.code,
        parsed.challengeId,
      );
      await addSecurityEvent({
        type: "sms_consent_verified",
        churchId,
        consentId: result.consentId,
        phoneHash: hashValue(parsed.phoneNumber),
        source: "web_form",
        verificationMethod: "sms_otp",
      });
      return res.json({ success: true });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        errorMessage:
          statusCode >= 500
            ? "Could not verify your SMS consent right now. Please try again."
            : error.message ||
              "That verification code is not valid or has expired.",
      });
    }
  },

  /** Cancels one public SMS challenge using its browser-held capability. */
  async cancelSmsConsent(req, res) {
    try {
      const churchId = String(req.params?.churchId || "").trim();
      if (!churchId) {
        throw httpError(400, "Could not confirm SMS signup cancellation.");
      }
      const parsed = parseSmsConsentCancellationBody(req.body);
      if (!parsed.ok) throw httpError(400, parsed.errorMessage);
      enforceRateLimit({
        scope: "sms-consent-cancel-ip",
        key: getClientIp(req),
        limit: 10,
        windowMs: 15 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });

      const result = await cancelSmsConsentVerification({
        churchId,
        phoneNumber: parsed.phoneNumber,
        challengeId: parsed.challengeId,
        cancellationToken: parsed.cancellationToken,
      });
      if (result.confirmed && !result.alreadyCancelled) {
        await addSecurityEvent({
          type: "sms_consent_verification_cancelled",
          churchId,
          consentId: result.consentId,
          phoneHash: hashValue(parsed.phoneNumber),
          source: "web_form",
        });
      }
      // The same response is used for wrong capabilities and stale challenges;
      // it reveals no existing subscription status.
      return res.json({ success: true, cancelled: result.confirmed });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        cancelled: false,
        errorMessage:
          statusCode >= 500
            ? "Could not confirm SMS signup cancellation. The verification code may remain usable until it expires."
            : error.message || "Could not confirm SMS signup cancellation.",
      });
    }
  },

  /** Church admins can record a member's verbal or signed-form consent. */
  async recordMemberSmsConsent(req, res) {
    try {
      const churchId = String(req.params?.churchId || "").trim();
      if (!churchId) throw httpError(400, "A church is required.");
      await assertCsrf(req);
      const admin = await requireAdminSession(req, churchId);
      const memberId = String(req.body?.memberId || "").trim();
      const phoneNumberSnapshot = String(req.body?.phoneNumberSnapshot || "").trim();
      const source = String(req.body?.source || "").trim();
      const consentedAt = String(req.body?.consentedAt || "").trim();
      if (req.body?.confirmed !== true) {
        throw httpError(400, "Confirm that the person agreed to receive WorshipSync SMS messages.");
      }
      if (!memberId) throw httpError(400, "Choose a roster member.");
      if (!normalizeUsPhoneNumber(phoneNumberSnapshot)) {
        throw httpError(400, "A valid mobile number is required.");
      }
      if (!["admin_verbal", "admin_signed_form"].includes(source)) {
        throw httpError(400, "Choose verbal consent or a signed form.");
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(consentedAt) || Number.isNaN(Date.parse(`${consentedAt}T00:00:00Z`)) || new Date(`${consentedAt}T00:00:00Z`).toISOString().slice(0, 10) !== consentedAt) {
        throw httpError(400, "Enter the date consent was obtained.");
      }
      if (consentedAt > nowIso().slice(0, 10)) {
        throw httpError(400, "The consent date cannot be in the future.");
      }
      const phoneNumber = normalizeUsPhoneNumber(phoneNumberSnapshot);
      const result = await recordAdminSmsConsent({
        churchId,
        memberId,
        phoneNumberSnapshot,
        source,
        consentedAt,
        recordedByUid: admin.user.uid,
      });
      try {
        await addSecurityEvent({
          type: "sms_consent_recorded_by_admin",
          churchId,
          consentId: result.consentId,
          memberId,
          phoneHash: hashValue(phoneNumber),
          source,
          recordedByUid: admin.user.uid,
        });
      } catch (auditError) {
        // The consent write is already durable; report success so the admin
        // doesn't retry a completed write and see a misleading conflict.
        console.error("Could not audit admin-recorded SMS consent.", auditError);
      }
      return res.json({ success: true, eligibility: { status: "enabled", eligible: true, phoneNumber } });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json(serializeAuthError(error, {
        errorMessage: statusCode >= 500
          ? "Could not record SMS consent. Try again in a moment."
          : error.message || "Could not record SMS consent.",
      }));
    }
  },

  async updateOwnProfile(req, res) {
    try {
      await assertCsrf(req);
      const session = await requireHumanSession(req);
      const displayName = String(req.body?.displayName || "").trim();
      if (!displayName) {
        throw httpError(400, "Display name is required.");
      }
      const auth = requireFirebaseAdmin();
      await auth.updateUser(session.user.uid, { displayName });
      const updatedUser = await upsertUserProfile({
        uid: session.user.uid,
        email: session.user.email,
        primaryEmail: session.user.primaryEmail || session.user.email,
        linkedMethods: session.user.linkedMethods || [],
        displayName,
      });
      await addSecurityEvent({
        type: "profile_updated",
        churchId: session.churchId,
        userId: session.user.uid,
      });
      return res.json({
        success: true,
        user: {
          uid: updatedUser.uid,
          email: updatedUser.email,
          displayName: updatedUser.displayName,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message || "Could not update your profile.",
      }));
    }
  },

  async updateOwnNotificationPreferences(req, res) {
    try {
      await assertCsrf(req);
      const session = await requireHumanSession(req);
      const membership = await getMembershipForUser(
        session.user.uid,
        session.churchId,
      );
      if (!membership) {
        throw httpError(404, "Membership not found.");
      }
      // Only the categories the client sent are overridden; the rest are
      // preserved. A partial save must never reset switches the UI did not
      // show — an older client that knows two categories would otherwise wipe
      // the others back to default on every toggle.
      const submitted = {};
      for (const category of NOTIFICATION_CATEGORY_KEYS) {
        if (req.body?.[category] !== undefined) {
          submitted[category] = req.body[category];
        }
      }
      const notifications = normalizeMembershipNotifications({
        ...membership.notifications,
        ...submitted,
      });
      await setDoc(
        COLLECTIONS.memberships,
        membership.membershipId,
        { notifications, updatedAt: nowIso() },
        { merge: true },
      );
      return res.json({ success: true, notifications });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage:
          error.message || "Could not update your notification settings.",
      }));
    }
  },

  async listTrustedHumanDevices(req, res) {
    try {
      const admin = await requireHumanSession(req);
      await requireAdminSession(req, admin.churchId);
      const devices = await listTrustedHumanDevicesForChurch(admin.churchId);
      return res.json({ success: true, devices });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async revokeTrustedHumanDevice(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireHumanSession(req);
      await requireAdminSession(req, admin.churchId);
      const device = await getDoc(
        COLLECTIONS.trustedHumanDevices,
        req.params.deviceId,
      );
      if (!device) {
        throw httpError(404, "Trusted device not found");
      }
      const membership = await getMembershipForUser(
        device.userId,
        admin.churchId,
      );
      if (!membership || membership.status !== "active") {
        throw httpError(404, "Trusted device not found");
      }
      const deviceId = String(req.params.deviceId || "");
      const db = requireFirestore();
      const revokedAt = nowIso();
      const fenceOperation = db
        ? await restrictiveAuthorizationFences.begin({
            kind: "trustedDevice",
            churchId: admin.churchId,
            subjectId: deviceId,
          })
        : null;
      if (db && !fenceOperation) throw authorizationStateUnavailable();
      const committed = db
        ? await (async () => {
            try {
              return await db.runTransaction(async (transaction) => {
            const deviceRef = db.collection(COLLECTIONS.trustedHumanDevices).doc(deviceId);
            const snapshot = await transaction.get(deviceRef);
            const fenceOperationRef = await restrictiveAuthorizationFences.getForTransaction(
              transaction,
              db,
              fenceOperation,
            );
            if (!snapshot.exists || snapshot.data()?.userId !== device.userId) {
              throw httpError(404, "Trusted device not found");
            }
            const current = { deviceId, ...snapshot.data() };
            const revision = Number.isSafeInteger(current.authorizationRevision) && current.authorizationRevision > 0
              ? current.authorizationRevision
              : 1;
            const nextRevision = current.revokedAt ? revision : revision + 1;
            const next = {
              ...current,
              revokedAt: current.revokedAt || revokedAt,
              revokedBy: current.revokedBy || admin.user.uid,
              authorizationRevision: nextRevision,
            };
            const event = trustedDeviceAuthorizationOutboxEvent(deviceId, next, admin.churchId, revokedAt);
            const outboxRef = db.collection(COLLECTIONS.authorizationOutbox).doc(event.eventId);
            const auditEvent = current.revokedAt ? null : createSecurityEventRecord({
              type: "trusted_device_revoked",
              churchId: admin.churchId,
              userId: admin.user.uid,
              targetUserId: device.userId,
              deviceId,
              trustedDeviceRevision: nextRevision,
            });
            const fencedEvent = restrictiveAuthorizationFences.commitInTransaction(
              transaction,
              fenceOperation,
              fenceOperationRef,
              event,
            );
            if (!current.revokedAt) transaction.update(deviceRef, {
              revokedAt: next.revokedAt,
              revokedBy: next.revokedBy,
              authorizationRevision: nextRevision,
            });
            transaction.set(outboxRef, fencedEvent);
            if (auditEvent) transaction.create(db.collection(COLLECTIONS.securityEvents).doc(auditEvent.eventId), auditEvent);
            return { event: fencedEvent, auditEvent };
              });
            } catch (error) {
              if (fenceOperation) await restrictiveAuthorizationFences.recoverOperation(fenceOperation, { force: true });
              throw error;
            }
          })()
        : await (async () => {
            const current = { ...device, deviceId };
            const revision = Number.isSafeInteger(current.authorizationRevision) && current.authorizationRevision > 0
              ? current.authorizationRevision : 1;
            const next = {
              ...current,
              revokedAt: current.revokedAt || revokedAt,
              revokedBy: current.revokedBy || admin.user.uid,
              authorizationRevision: current.revokedAt ? revision : revision + 1,
            };
            const event = trustedDeviceAuthorizationOutboxEvent(deviceId, next, admin.churchId, revokedAt);
            const auditEvent = current.revokedAt ? null : createSecurityEventRecord({
              type: "trusted_device_revoked",
              churchId: admin.churchId,
              userId: admin.user.uid,
              targetUserId: device.userId,
              deviceId,
              trustedDeviceRevision: next.authorizationRevision,
            });
            await setDoc(COLLECTIONS.trustedHumanDevices, deviceId, next);
            await setDoc(COLLECTIONS.authorizationOutbox, event.eventId, event);
            if (auditEvent) await setDoc(COLLECTIONS.securityEvents, auditEvent.eventId, auditEvent);
            return { event, auditEvent };
          })();
      if (committed.auditEvent) logCommittedSecurityEvents([committed.auditEvent]);
      await dispatchAuthorizationOutboxBestEffort(committed.event.eventId);
      try {
        await ensureAuthorizationRecordReady(committed.event);
      } catch (error) {
        logAuthEvent("warn", "authorization.trusted_device_revocation_pending", {
          eventId: committed.event.eventId,
          deviceId,
          errorCode: String(error?.code || error?.name || "propagation_pending").slice(0, 64),
        });
        return res.status(202).json({
          success: true,
          authorizationPropagation: { status: "pending", eventId: committed.event.eventId },
        });
      }
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async listChurchMembers(req, res) {
    try {
      await requireAdminSession(req, req.params.churchId);
      const memberships = (await listMembershipsForChurch(req.params.churchId))
        .filter((membership) => membership.status === "active");
      let auth = null;
      try {
        auth = requireFirebaseAdmin();
      } catch {
        auth = null;
      }
      const members = await Promise.all(
        memberships.map(async (membership) => {
          const user = await getUserByUid(membership.userId);
          let linkedMethods = normalizeLinkedMethods(user?.linkedMethods || []);
          let primaryEmail = user?.primaryEmail || user?.email || "";
          if (auth) {
            try {
              const authRecord = await auth.getUser(membership.userId);
              linkedMethods = extractLinkedMethodsFromAuthRecord(authRecord);
              primaryEmail = normalizeEmail(authRecord.email || primaryEmail);
              await setDoc(
                COLLECTIONS.users,
                membership.userId,
                {
                  primaryEmail,
                  linkedMethods,
                },
                { merge: true },
              );
            } catch {
              // Keep fallback profile values if admin record lookup fails.
            }
          }
          return {
            ...membership,
            accessRevision: membershipAccessRevision(membership),
            controllerAccess:
              membership.role === "admin"
                ? "full"
                : normalizeControllerAccess(
                    membership.controllerAccess ?? membership.appAccess,
                    "view",
                  ),
            appAccess: legacyAppAccessForController(
              membership.role === "admin"
                ? "full"
                : normalizeControllerAccess(
                    membership.controllerAccess ?? membership.appAccess,
                    "view",
                  ),
            ),
            permissions: await normalizeMembershipPermissionsForChurch({
              permissions: membership.permissions,
              role: membership.role,
              churchId: req.params.churchId,
            }),
            boardAccess: effectiveBoardAccess({
              sessionKind: SESSION_KIND_HUMAN,
              role: membership.role,
              controllerAccess: normalizeControllerAccess(
                membership.role === "admin" ? "full" : membership.controllerAccess ?? membership.appAccess,
                "view",
              ),
              permissions: normalizeMembershipPermissions(membership.permissions, membership.role),
            }),
            user: user
              ? {
                  ...user,
                  primaryEmail,
                  linkedMethods,
                }
              : null,
          };
        }),
      );
      return res.json({ success: true, members });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async listChurchInvites(req, res) {
    try {
      await requireAdminSession(req, req.params.churchId);
      const invites = await queryDocs(
        COLLECTIONS.invites,
        [{ field: "churchId", value: req.params.churchId }],
        { limit: 200 },
      );
      const pendingInvites = invites
        .filter(
          (invite) =>
            invite.status === "pending" || invite.status === "expired",
        )
        .sort(
          (a, b) =>
            new Date(b.lastSentAt || b.createdAt || 0).getTime() -
            new Date(a.lastSentAt || a.createdAt || 0).getTime(),
        );
      return res.json({
        success: true,
        invites: pendingInvites.map((invite) =>
          sanitizeInviteWithEffectiveStatus(invite),
        ),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateRecoveryEmail(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const recoveryEmail = normalizeEmail(req.body?.recoveryEmail);
      if (!recoveryEmail) {
        throw httpError(400, "Recovery email is required.");
      }
      const church = await getChurchById(req.params.churchId);
      if (!church) {
        throw httpError(404, "Church not found");
      }
      await setDoc(
        COLLECTIONS.churches,
        req.params.churchId,
        { recoveryEmail },
        { merge: true },
      );
      await addSecurityEvent({
        type: "recovery_email_updated",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        recoveryEmail,
      });
      return res.json({
        success: true,
        church: {
          churchId: req.params.churchId,
          recoveryEmail,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateChurchBranding(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const branding = normalizeChurchBrandingForStorage(req.body);
      const rtdb = requireRealtimeDatabase();

      await rtdb.ref(getChurchBrandingPath(req.params.churchId)).set(branding);
      await addSecurityEvent({
        type: "church_branding_updated",
        churchId: req.params.churchId,
        userId: admin.user.uid,
      });

      return res.json({
        success: true,
        branding,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateChurchIntegrations(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const integrationUpdate = normalizeChurchIntegrationsAdminUpdate(
        req.body,
      );
      const rtdb = requireRealtimeDatabase();
      const integrationsRef = rtdb.ref(
        getChurchIntegrationsPath(req.params.churchId),
      );

      await integrationsRef.update(integrationUpdate);
      const savedSnapshot = await integrationsRef.once("value");
      const integrations = normalizeChurchIntegrationsForStorage(
        savedSnapshot.val(),
      );
      await addSecurityEvent({
        type: "church_integrations_updated",
        churchId: req.params.churchId,
        userId: admin.user.uid,
      });

      return res.json({
        success: true,
        integrations,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateCurrentServiceWorkspace(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const workspacePatch = normalizeCurrentServiceWorkspacePatch(req.body);
      const rtdb = requireRealtimeDatabase();
      const workspaceRef = rtdb.ref(
        getCurrentServiceWorkspacePath(req.params.churchId),
      );

      if (Object.keys(workspacePatch.sections).length > 0) {
        await workspaceRef.child("sections").update(workspacePatch.sections);
      }
      if (workspacePatch.outputPreviewIds !== undefined) {
        await workspaceRef.update({
          outputPreviewIds:
            workspacePatch.outputPreviewIds.length > 0
              ? workspacePatch.outputPreviewIds
              : null,
          outputPreviewsConfigured: true,
        });
      }
      const savedSnapshot = await workspaceRef.once("value");
      const currentServiceWorkspace =
        normalizeCurrentServiceWorkspaceForStorage(savedSnapshot.val());
      await addSecurityEvent({
        type: "current_service_workspace_updated",
        churchId: req.params.churchId,
        userId: admin.user.uid,
      });

      return res.json({
        success: true,
        currentServiceWorkspace,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  ...teamsAuthHandlers,
  async createInvite(req, res) {
    let reservedInvite = null;
    let emailSent = false;
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        throw httpError(400, "Email is required.");
      }
      const role = req.body?.role;
      if (role !== "admin" && role !== "member") {
        throw httpError(400, "Choose a valid role.");
      }
      const controllerAccess = normalizeControllerAccess(
        req.body?.controllerAccess ??
          req.body?.appAccess ??
          (role === "admin" ? "full" : "none"),
        "",
      );
      if (!controllerAccess) {
        throw httpError(400, "Choose a valid Controller access level.");
      }
      if (role === "admin" && controllerAccess !== "full") {
        throw httpError(400, "Admins must keep full access.");
      }
      const appAccess = legacyAppAccessForController(controllerAccess);
      const permissions = await normalizeMembershipPermissionsForChurch({
        permissions: req.body?.permissions,
        role,
        churchId: req.params.churchId,
      });
      // Optional binding to a roster member. When present, accepting this
      // invite links that member record to the new account — the only path
      // besides a logged-in intake submission that may establish the link.
      // Validated against this church so an invite cannot point at another
      // church's roster.
      const memberId = String(req.body?.memberId || "").trim();
      if (memberId) {
        const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
        if (!member || member.churchId !== req.params.churchId) {
          throw httpError(404, "Member not found.");
        }
        if (member.userId) {
          throw httpError(
            400,
            "That member is already linked to an account. Unlink them first.",
          );
        }
        // An invite to someone who already belongs to this church is a dead
        // end: `acceptInviteMembership` rejects them with "You are already a
        // member of this church", so they would get mail they cannot act on
        // and the member would stay unlinked. Linking is the right action.
        const existingUser = await getUserByEmail(email);
        if (existingUser) {
          const memberships = await listMembershipsForChurch(
            req.params.churchId,
          );
          const alreadyInChurch = memberships.some(
            (membership) =>
              membership.userId === existingUser.uid &&
              membership.status === "active",
          );
          if (alreadyInChurch) {
            throw httpError(
              400,
              "That person already has an account here. Link it to this member instead of inviting them.",
            );
          }
        }
      }
      const existingInviteBeforeQuota = await findOutstandingInviteByEmail(
        req.params.churchId,
        email,
      );
      if (existingInviteBeforeQuota) {
        const error = httpError(
          409,
          isInviteExpired(existingInviteBeforeQuota)
            ? `The previous invitation for ${email} expired.`
            : `An invitation for ${email} already exists.`,
        );
        error.existingInvite = sanitizeInviteWithEffectiveStatus(
          existingInviteBeforeQuota,
        );
        throw error;
      }
      enforceRateLimit({
        scope: "invite-create",
        key: `${req.params.churchId}:${admin.user.uid}`,
        limit: 50,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });

      const rawToken = `${createNumericCode()}-${crypto.randomUUID()}`;
      const inviteId = createId("invite");
      const invite = {
        inviteId,
        churchId: req.params.churchId,
        email,
        role,
        controllerAccess,
        appAccess,
        permissions,
        ...(memberId ? { memberId } : {}),
        status: "pending",
        tokenHash: hashValue(rawToken),
        expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
        createdAt: nowIso(),
        lastSentAt: nowIso(),
        acceptedAt: null,
        createdByUid: admin.user.uid,
      };
      const existingInvite = await createInviteIfAvailable(invite);
      if (existingInvite) {
        const error = httpError(
          409,
          isInviteExpired(existingInvite)
            ? `The previous invitation for ${email} expired.`
            : `An invitation for ${email} already exists.`,
        );
        error.existingInvite =
          sanitizeInviteWithEffectiveStatus(existingInvite);
        throw error;
      }
      reservedInvite = invite;
      const church = await getChurchById(req.params.churchId);
      if (!church) {
        throw httpError(404, "Church not found");
      }
      const churchNameTrimmed = church.name ? String(church.name).trim() : "";
      const churchName = churchNameTrimmed || "your church";
      const churchNameSubject = churchNameTrimmed || "Your church";
      const inviteLink = buildInviteUrl(rawToken);
      const inviteEmail = await renderInviteEmail(inviteLink, { churchName });
      await sendEmail({
        to: email,
        subject: `${churchNameSubject} invites you to join WorshipSync`,
        textBody: inviteEmail.text,
        htmlBody: inviteEmail.html,
        tags: {
          category: "church_invite",
          churchId: req.params.churchId,
          inviteId,
          role,
        },
      });
      emailSent = true;
      if (memberId) {
        // Do not make the roster look invited when initial delivery failed.
        await setDoc(
          COLLECTIONS.teamRosterMembers,
          memberId,
          { invitedAt: nowIso() },
          { merge: true },
        );
      }
      await addSecurityEvent({
        type: "invite_created",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        inviteId,
        email,
      });
      return res.json({
        success: true,
        invite: sanitizeInviteWithBoardAccess({
          ...invite,
          inviteLink,
        }),
      });
    } catch (error) {
      if (reservedInvite && !emailSent) {
        try {
          await deleteUnsentInvite({
            churchId: reservedInvite.churchId,
            inviteId: reservedInvite.inviteId,
            tokenHash: reservedInvite.tokenHash,
          });
        } catch (cleanupError) {
          logAuthEvent("error", "invite_create.cleanup_failed", {
            inviteId: reservedInvite.inviteId,
            message: cleanupError.message,
          });
        }
      }
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
        ...(error.existingInvite
          ? { existingInvite: error.existingInvite }
          : {}),
      }));
    }
  },

  async updateInviteAccess(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const inviteId = String(req.params.inviteId || "").trim();
      if (!inviteId) {
        throw httpError(400, "Invite id is required.");
      }
      const { role, controllerAccess, permissions } =
        validateUpdateInviteAccessPayload(req.body);
      const buildAccessUpdate = async (currentInvite, transaction) => {
        const basePermissions =
          currentInvite.role === "admin" && role !== "admin"
            ? {
                teamScopes: currentInvite.permissions?.teamScopes,
                boards: currentInvite.permissions?.boards,
              }
            : currentInvite.permissions;
        return {
          role,
          controllerAccess,
          appAccess: legacyAppAccessForController(controllerAccess),
          permissions: await normalizeMembershipPermissionsForChurch({
            permissions: mergeMembershipPermissions(basePermissions, permissions),
            role,
            churchId: req.params.churchId,
            transaction,
          }),
        };
      };
      const db = requireFirestore();
      let updatedInvite;
      if (db) {
        updatedInvite = await db.runTransaction(async (transaction) => {
          const inviteRef = db.collection(COLLECTIONS.invites).doc(inviteId);
          const inviteSnapshot = await transaction.get(inviteRef);
          if (!inviteSnapshot.exists) {
            throw httpError(404, "Invite not found.");
          }
          const currentInvite = inviteSnapshot.data();
          if (currentInvite.churchId !== req.params.churchId) {
            throw httpError(404, "Invite not found.");
          }
          if (currentInvite.status !== "pending") {
            throw httpError(400, "Only pending invites can be updated.");
          }
          const accessUpdate = await buildAccessUpdate(currentInvite, transaction);
          transaction.update(inviteRef, accessUpdate);
          return { ...currentInvite, inviteId, ...accessUpdate };
        });
      } else {
        updatedInvite = await withInviteMutationLock(inviteId, async () => {
          const currentInvite = await getDoc(COLLECTIONS.invites, inviteId);
          if (!currentInvite || currentInvite.churchId !== req.params.churchId) {
            throw httpError(404, "Invite not found.");
          }
          if (currentInvite.status !== "pending") {
            throw httpError(400, "Only pending invites can be updated.");
          }
          const accessUpdate = await buildAccessUpdate(currentInvite);
          await setDoc(COLLECTIONS.invites, inviteId, accessUpdate, { merge: true });
          return { ...currentInvite, inviteId, ...accessUpdate };
        });
      }
      await addSecurityEvent({
        type: "invite_access_updated",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        inviteId,
        email: updatedInvite.email || null,
        controllerAccess: updatedInvite.controllerAccess,
        appAccess: updatedInvite.appAccess,
        permissions: updatedInvite.permissions,
      });
      return res.json({
        success: true,
        invite: sanitizeInviteWithBoardAccess(updatedInvite),
      });
    } catch (error) {
      return respondInviteAccessError(res, error);
    }
  },

  async revokeChurchInvite(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const inviteId = String(req.params.inviteId || "").trim();
      if (!inviteId) {
        throw httpError(400, "Invite id is required.");
      }
      const invite = await getDoc(COLLECTIONS.invites, inviteId);
      if (!invite || invite.churchId !== req.params.churchId) {
        throw httpError(404, "Invite not found.");
      }
      if (invite.status !== "pending") {
        throw httpError(400, "Only pending invites can be revoked.");
      }
      await setDoc(
        COLLECTIONS.invites,
        inviteId,
        {
          status: "revoked",
          revokedAt: nowIso(),
          revokedByUid: admin.user.uid,
        },
        { merge: true },
      );
      await addSecurityEvent({
        type: "invite_revoked",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        inviteId,
        email: invite.email || null,
      });
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message || "Could not revoke this invite",
      }));
    }
  },

  async removeExpiredChurchInvite(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const inviteId = String(req.params.inviteId || "").trim();
      const invite = await getDoc(COLLECTIONS.invites, inviteId);
      if (!invite || invite.churchId !== req.params.churchId) {
        throw httpError(404, "Invite not found.");
      }
      if (
        invite.status !== "expired" &&
        !(invite.status === "pending" && isInviteExpired(invite))
      ) {
        throw httpError(400, "Only expired invites can be removed.");
      }
      await deleteDoc(COLLECTIONS.invites, inviteId);
      await addSecurityEvent({
        type: "invite_expired_removed",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        inviteId,
        email: invite.email || null,
      });
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message || "Could not remove this expired invite",
      }));
    }
  },

  async getInvitePreview(req, res) {
    try {
      enforceRateLimit({
        scope: "invite-preview",
        key: getClientIp(req),
        limit: 60,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });
      const token = String(req.query?.token || "").trim();
      if (!token) {
        throw httpError(400, "Invite token is required.");
      }
      const invite = await findDocByTokenHash(COLLECTIONS.invites, token);
      if (!invite) {
        throw httpError(404, "Invite not found.");
      }
      if (invite.status === "revoked") {
        throw httpError(400, "This invite was revoked.");
      }
      if (invite.status === "expired" || isInviteExpired(invite)) {
        throw httpError(400, "This invite has expired.");
      }
      const church = await getChurchById(invite.churchId);
      const churchName =
        (church && church.name && String(church.name).trim()) || "your church";
      return res.json({
        success: true,
        churchName,
        smsInviteConsentEnabled: isInviteSmsConsentEnabled(),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not load invite details",
      });
    }
  },

  /** Returns SMS details only after the invited account has accepted the invite. */
  async getInviteSmsContext(req, res) {
    try {
      const context = await getAcceptedInviteSmsContext({
        inviteToken: req.body?.inviteToken,
        idToken: req.body?.idToken,
      });
      const consent = context.rosterPhoneNumber
        ? await getDoc(
            COLLECTIONS.smsConsents,
            smsConsentIdForChurchPhone(context.invite.churchId, context.rosterPhoneNumber),
          )
        : null;
      const consentStatus =
        consent?.status === "opted_out" || consent?.optedOutAt || consent?.optedOut === true
          ? "opted_out"
          : consent?.status === "opted_in"
            ? "opted_in"
            : consent?.status === "pending" && consent.verificationCodeHash &&
                new Date(consent.verificationExpiresAt || "").getTime() > Date.now()
              ? "pending"
              : "none";
      return res.json({
        success: true,
        smsInviteConsentEnabled: true,
        ...(context.rosterPhoneNumber ? { rosterPhoneNumber: context.rosterPhoneNumber } : {}),
        smsConsentStatus: consentStatus,
      });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        errorMessage: statusCode >= 500
          ? "Could not load SMS signup details. You can continue without SMS or try again."
          : error.message || "Could not load SMS signup details.",
      });
    }
  },

  /** Invitation signup uses the same church-and-phone consent record as every other path. */
  async submitInviteSmsConsent(req, res) {
    let deliveryMayHaveOccurred = false;
    let activeChallenge = null;
    let pendingChallengeCancellation = null;
    try {
      const parsed = parseSmsConsentBody(req.body);
      if (!parsed.ok) throw httpError(400, parsed.errorMessage);
      const context = await getAcceptedInviteSmsContext({
        inviteToken: req.body?.inviteToken,
        idToken: req.body?.idToken,
      });
      const expectedRosterPhone = normalizeUsPhoneNumber(
        req.body?.expectedRosterPhoneNumber || "",
      ) || "";
      if (context.rosterPhoneNumber !== expectedRosterPhone) {
        throw httpError(409, "This mobile number changed. Reload the invite and review it before opting in.");
      }
      if (context.rosterPhoneNumber && parsed.phoneNumber !== context.rosterPhoneNumber) {
        throw httpError(409, "Use the mobile number saved for this church invitation.");
      }
      enforceRateLimit({
        scope: "invite-sms-consent-ip",
        key: `${getClientIp(req)}:${hashValue(req.body?.inviteToken || "")}`,
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      enforceRateLimit({
        scope: "sms-consent-phone",
        key: `${context.invite.churchId}:${hashValue(parsed.phoneNumber)}`,
        limit: 3,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });

      const existingConsent = await getDoc(
        COLLECTIONS.smsConsents,
        smsConsentIdForChurchPhone(context.invite.churchId, parsed.phoneNumber),
      );
      if (existingConsent?.status === "opted_out" || existingConsent?.optedOutAt || existingConsent?.optedOut === true) {
        return res.json({ success: true, outcome: "opted_out" });
      }
      if (existingConsent?.status === "opted_in") {
        return res.json({ success: true, outcome: "already_opted_in" });
      }
      if (
        existingConsent?.status === "pending" &&
        existingConsent.verificationCodeHash &&
        new Date(existingConsent.verificationExpiresAt || "").getTime() > Date.now() &&
        (existingConsent.source !== "invite_signup" ||
          existingConsent.inviteId !== context.invite.inviteId ||
          existingConsent.userId !== context.user.uid)
      ) {
        return res.json({ success: true, outcome: "verification_pending" });
      }

      const { consentId, challenge, shouldSend, retry, alreadyOptedIn } = await upsertSmsConsent(
        context.invite.churchId,
        parsed.phoneNumber,
        {
          ...parsed,
          source: "invite_signup",
          consentProvenance: {
            inviteId: context.invite.inviteId,
            memberId: context.memberId || null,
            signupOrigin: "church_invitation",
            rosterPhoneSnapshot: context.rosterPhoneNumber || null,
            userId: context.user.uid,
          },
          preserveExistingActive: true,
        },
      );
      if (alreadyOptedIn) {
        return res.json({ success: true, outcome: "already_opted_in" });
      }
      activeChallenge = challenge || null;
      pendingChallengeCancellation = challenge ? {
        churchId: context.invite.churchId,
        phoneNumber: parsed.phoneNumber,
        challengeId: challenge.challengeId,
        cancellationToken: challenge.cancellationToken,
      } : null;
      // A retry can refer to a challenge delivered by an earlier request. If
      // anything later fails, keep the client from treating it as safe to resend.
      deliveryMayHaveOccurred = Boolean(!shouldSend && challenge);
      if (shouldSend && challenge) {
        const messagingConfig = await getDoc(
          COLLECTIONS.churchMessagingConfigs,
          context.invite.churchId,
        );
        try {
          deliveryMayHaveOccurred = true;
          const delivery = await sendSmsConsentVerificationCode({
            phoneNumber: parsed.phoneNumber,
            code: challenge.code,
            challengeId: challenge.challengeId,
            config: messagingConfig,
          });
          if (["uncertain", "unknown"].includes(String(delivery?.outcome || delivery?.status || "").toLowerCase())) {
            await markInviteSmsChallengeDelivery({
              consentId,
              challengeId: challenge.challengeId,
              status: "unknown",
            });
            return res.status(202).json({
              success: false,
              outcome: "delivery_uncertain",
              challengeId: challenge.challengeId,
              cancellationToken: challenge.cancellationToken,
              errorMessage: "The SMS provider outcome is uncertain. Check your messages before trying again, or continue without SMS.",
            });
          }
          if (
            String(delivery?.outcome || "").toLowerCase() === "failed" ||
            String(delivery?.status || "").toLowerCase() === "failed"
          ) {
            const definitive = delivery?.definitive === true ||
              String(delivery?.outcome || "").toLowerCase() === "failed" ||
              String(delivery?.status || "").toLowerCase() === "failed";
            await markInviteSmsChallengeDelivery({
              consentId,
              challengeId: challenge.challengeId,
              status: definitive ? "failed" : "unknown",
            });
            return res.status(definitive ? 502 : 202).json({
              success: false,
              outcome: definitive ? "delivery_failed" : "delivery_uncertain",
              challengeId: challenge.challengeId,
              cancellationToken: challenge.cancellationToken,
              errorMessage: definitive
                ? "The SMS provider rejected the verification text. You can try sending a new code or continue without SMS."
                : "The SMS provider outcome is uncertain. Check your messages before trying again, or continue without SMS.",
            });
          }
          await markSmsConsentChallengeSent({
            consentId,
            challengeId: challenge.challengeId,
            provider: delivery?.provider,
            method: delivery?.method,
          });
        } catch (deliveryError) {
          const providerErrorCode = String(deliveryError?.code || "");
          const timeoutOrNetworkFailure =
            deliveryError?.name === "AbortError" ||
            /TIMEOUT|ETIMEDOUT|ECONNRESET|ECONNABORTED|EAI_AGAIN|ECONNREFUSED/i.test(providerErrorCode) ||
            Number(deliveryError?.statusCode) === 408;
          const definitive =
            !timeoutOrNetworkFailure && (
              deliveryError?.code === "sms_provider_not_configured" ||
              Boolean(deliveryError?.statusCode >= 400 && deliveryError.statusCode < 500) ||
              Boolean(providerErrorCode && /^\d{5}$/.test(providerErrorCode))
            );
          const outcome = definitive ? "delivery_failed" : "delivery_uncertain";
          await markInviteSmsChallengeDelivery({
            consentId,
            challengeId: challenge.challengeId,
            status: definitive ? "failed" : "unknown",
          });
          return res.status(definitive ? 502 : 202).json({
            success: false,
            outcome,
            challengeId: challenge.challengeId,
            cancellationToken: challenge.cancellationToken,
            errorMessage: definitive
              ? "The SMS provider rejected the verification text. You can try sending a new code or continue without SMS."
              : "The SMS provider outcome is uncertain. Check your messages before trying again, or continue without SMS.",
          });
        }
      }
      if (!retry) {
        await addSecurityEvent({
          type: "sms_consent_verification_requested",
          churchId: context.invite.churchId,
          consentId,
          phoneHash: hashValue(parsed.phoneNumber),
          source: "invite_signup",
          inviteId: context.invite.inviteId,
          consentVersion: SMS_CONSENT_VERSION,
        });
      }
      const currentConsent = !shouldSend
        ? await getDoc(COLLECTIONS.smsConsents, consentId)
        : null;
      const deliveryStatus = shouldSend
        ? "sent"
        : currentConsent?.verificationDeliveryStatus || "unknown";
      return res.json({
        success: true,
        outcome: !shouldSend && deliveryStatus !== "sent"
          ? "delivery_uncertain"
          : "verification_required",
        deliveryStatus,
        challengeId: challenge.challengeId,
        cancellationToken: challenge.cancellationToken,
      });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      if (!deliveryMayHaveOccurred && pendingChallengeCancellation) {
        try {
          const cancellation = await cancelSmsConsentVerification(pendingChallengeCancellation);
          if (!cancellation.confirmed) {
            console.warn("Could not clear an undelivered SMS verification challenge after a pre-send failure.");
          }
        } catch (cancellationError) {
          console.error("Could not clear an undelivered SMS verification challenge after a pre-send failure.", cancellationError);
        }
      }
      const outcome = deliveryMayHaveOccurred ? "delivery_uncertain" : "rejected_before_send";
      return res.status(statusCode).json({
        success: false,
        outcome,
        ...(deliveryMayHaveOccurred && activeChallenge
          ? {
              challengeId: activeChallenge.challengeId,
              cancellationToken: activeChallenge.cancellationToken,
            }
          : {}),
        errorMessage:
          deliveryMayHaveOccurred || statusCode >= 500
            ? "Could not start SMS verification. You can continue without SMS or try again later."
            : error.message || "Could not start SMS verification.",
      });
    }
  },

  async cancelInviteSmsConsent(req, res) {
    try {
      const parsed = parseSmsConsentCancellationBody(req.body);
      if (!parsed.ok) throw httpError(400, parsed.errorMessage);
      const context = await getAcceptedInviteSmsContext({
        inviteToken: req.body?.inviteToken,
        idToken: req.body?.idToken,
      });
      const expectedRosterPhone = normalizeUsPhoneNumber(
        req.body?.expectedRosterPhoneNumber || "",
      ) || "";
      if (
        context.rosterPhoneNumber !== expectedRosterPhone ||
        (expectedRosterPhone && parsed.phoneNumber !== expectedRosterPhone)
      ) {
        throw httpError(409, "This mobile number changed. Reload the invite before continuing.");
      }
      const consentId = smsConsentIdForChurchPhone(context.invite.churchId, parsed.phoneNumber);
      const consent = await getDoc(COLLECTIONS.smsConsents, consentId);
      if (
        consent?.source !== "invite_signup" ||
        consent?.inviteId !== context.invite.inviteId ||
        consent?.userId !== context.user.uid ||
        consent?.rosterPhoneSnapshot !== (context.rosterPhoneNumber || null) ||
        consent?.status !== "pending"
      ) {
        return res.json({ success: true, cancelled: false });
      }
      const result = await cancelSmsConsentVerification({
        churchId: context.invite.churchId,
        phoneNumber: parsed.phoneNumber,
        challengeId: parsed.challengeId,
        cancellationToken: parsed.cancellationToken,
      });
      if (result.confirmed && !result.alreadyCancelled) {
        await addSecurityEvent({
          type: "sms_consent_verification_cancelled",
          churchId: context.invite.churchId,
          consentId,
          phoneHash: hashValue(parsed.phoneNumber),
          source: "invite_signup",
          inviteId: context.invite.inviteId,
        });
      }
      return res.json({ success: true, cancelled: result.confirmed });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        cancelled: false,
        errorMessage: statusCode >= 500
          ? "Could not confirm SMS signup cancellation. You can continue without SMS or retry."
          : error.message || "Could not confirm SMS signup cancellation.",
      });
    }
  },

  async verifyInviteSmsConsent(req, res) {
    try {
      const parsed = parseSmsConsentVerificationBody(req.body);
      if (!parsed.ok) throw httpError(400, parsed.errorMessage);
      const context = await getAcceptedInviteSmsContext({
        inviteToken: req.body?.inviteToken,
        idToken: req.body?.idToken,
      });
      const expectedRosterPhone = normalizeUsPhoneNumber(
        req.body?.expectedRosterPhoneNumber || "",
      ) || "";
      if (context.rosterPhoneNumber !== expectedRosterPhone) {
        throw httpError(409, "This mobile number changed. Reload the invite and review it before opting in.");
      }
      if (context.rosterPhoneNumber && parsed.phoneNumber !== context.rosterPhoneNumber) {
        throw httpError(409, "Use the mobile number saved for this church invitation.");
      }
      const consentId = smsConsentIdForChurchPhone(
        context.invite.churchId,
        parsed.phoneNumber,
      );
      const consent = await getDoc(COLLECTIONS.smsConsents, consentId);
      if (
        consent?.source !== "invite_signup" ||
        consent?.inviteId !== context.invite.inviteId ||
        consent?.userId !== context.user.uid ||
        consent?.rosterPhoneSnapshot !== (context.rosterPhoneNumber || null)
      ) {
        throw httpError(409, "This SMS verification is no longer available. Start again from the invitation.");
      }
      enforceRateLimit({
        scope: "sms-consent-verify-ip",
        key: `${getClientIp(req)}:${hashValue(parsed.phoneNumber)}`,
        limit: 10,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });
      const result = await verifySmsConsent(
        context.invite.churchId,
        parsed.phoneNumber,
        parsed.code,
        parsed.challengeId,
      );
      await addSecurityEvent({
        type: "sms_consent_verified",
        churchId: context.invite.churchId,
        consentId: result.consentId,
        phoneHash: hashValue(parsed.phoneNumber),
        source: "invite_signup",
        inviteId: context.invite.inviteId,
        verificationMethod: "sms_otp",
      });
      return res.json({ success: true });
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        ...(error.code ? { code: error.code } : {}),
        errorMessage:
          statusCode >= 500
            ? "Could not verify SMS consent right now. You can continue without SMS or try again."
            : error.message || "That verification code is not valid or has expired.",
      });
    }
  },

  async acceptInvite(req, res) {
    try {
      enforceRateLimit({
        scope: "invite-accept",
        key: `${getClientIp(req)}:${hashValue(req.body?.token || "")}`,
        limit: 10,
        windowMs: 30 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });

      const token = req.body?.token || "";
      if (!token) {
        throw httpError(400, "Invite token is required.");
      }
      const invite = await findDocByTokenHash(COLLECTIONS.invites, token);
      if (!invite || invite.status !== "pending") {
        if (invite && invite.status === "revoked") {
          throw httpError(400, "This invite was revoked.");
        }
        throw httpError(400, "This invite is not active.");
      }
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        await setDoc(
          COLLECTIONS.invites,
          invite.inviteId,
          { status: "expired" },
          { merge: true },
        );
        throw httpError(400, "This invite has expired.");
      }

      const idToken = String(req.body?.idToken || "").trim();
      if (!idToken) {
        throw httpError(
          401,
          "Sign in with the invited email address before accepting this invite.",
        );
      }
      const verified = await verifyIdToken(idToken);
      if (normalizeEmail(verified.email || "") !== invite.email) {
        throw httpError(403, "This invite is for a different email address.");
      }
      const user = await upsertProfileFromVerifiedToken(verified);

      const acceptedInvite = await acceptInviteMembership({ invite, user });
      await addSecurityEvent({
        type: "invite_accepted",
        churchId: acceptedInvite.churchId,
        userId: user.uid,
        inviteId: acceptedInvite.inviteId,
        role: acceptedInvite.role,
        controllerAccess: acceptedInvite.controllerAccess,
        appAccess: acceptedInvite.appAccess,
        permissions: acceptedInvite.permissions,
      });
      await sendInviteAcceptedAdminNotifications({ invite: acceptedInvite, user }).catch(
        (error) =>
          logAuthEvent("warn", "invite.accepted.notify.error", {
            churchId: invite.churchId,
            inviteId: invite.inviteId,
            userId: user.uid,
            errorMessage: error?.message || "notification failed",
          }),
      );

      return res.json({
        success: true,
        email: invite.email,
        churchId: invite.churchId,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not accept this invite",
      });
    }
  },

  async makeAdmin(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const targetUserId = req.params.userId;
      if (targetUserId === admin.user.uid) {
        throw httpError(400, "This account already has admin access.");
      }
      const memberships = await listMembershipsForChurch(req.params.churchId);
      const targetMembership = memberships.find(
        (m) => m.userId === targetUserId,
      );
      if (!targetMembership) {
        throw httpError(404, "Membership not found");
      }
      if (targetMembership.status !== "active") {
        throw httpError(400, "Only active members can be made admins.");
      }
      if (targetMembership.role === "admin") {
        throw httpError(400, "That member is already a church admin.");
      }
      await promoteAdminMembership({
        churchId: req.params.churchId,
        userId: targetUserId,
        actorUid: admin.user.uid,
      });
      const church = await getChurchById(req.params.churchId);
      return res.json({ success: true, church });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async removeAdmin(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const targetUserId = req.params.userId;
      if (targetUserId === admin.user.uid) {
        throw httpError(
          400,
          "Cannot remove your own admin access. Ask another church admin for help.",
        );
      }
      const memberships = await listMembershipsForChurch(req.params.churchId);
      const targetMembership = memberships.find(
        (m) => m.userId === targetUserId,
      );
      if (!targetMembership) {
        throw httpError(404, "Membership not found");
      }
      if (
        targetMembership.role !== "admin" ||
        targetMembership.status !== "active"
      ) {
        throw httpError(400, "That member is not an active church admin.");
      }
      const activeAdmins = memberships.filter(
        (m) => m.role === "admin" && m.status === "active",
      );
      if (activeAdmins.length <= 1) {
        throw httpError(
          400,
          "Cannot remove the last admin for this church. Invite another admin first.",
        );
      }
      const demotion = await demoteAdminMembership({
        churchId: req.params.churchId,
        userId: targetUserId,
        actorUid: admin.user.uid,
      });
      logCommittedSecurityEvents(demotion.auditEvents);
      const church = await getChurchById(req.params.churchId);
      const response = {
        success: true,
        church,
        authorizationPropagation: demotion.authorizationPropagation,
      };
      return demotion.authorizationPropagation?.status === "pending"
        ? res.status(202).json(response)
        : res.json(response);
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async removeMember(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const targetUserId = req.params.userId;
      if (targetUserId === admin.user.uid) {
        throw httpError(
          400,
          "Cannot remove your own membership. Ask another church admin for help.",
        );
      }
      const memberships = await listMembershipsForChurch(req.params.churchId);
      const targetMembership = memberships.find(
        (membership) =>
          membership.userId === targetUserId && membership.status === "active",
      );
      if (!targetMembership) {
        throw httpError(404, "Membership not found");
      }
      if (targetMembership.role === "admin") {
        const activeAdmins = memberships.filter(
          (membership) =>
            membership.role === "admin" && membership.status === "active",
        );
        if (activeAdmins.length <= 1) {
          throw httpError(
            400,
            "Cannot remove the last admin for this church. Invite another admin first.",
          );
        }
      }
      const removal = await removeChurchMembership({
        churchId: req.params.churchId,
        userId: targetUserId,
        actorUid: admin.user.uid,
      });
      logCommittedSecurityEvents(removal.auditEvents);
      const response = {
        success: true,
        authorizationPropagation: removal.authorizationPropagation,
      };
      return removal.authorizationPropagation?.status === "pending"
        ? res.status(202).json(response)
        : res.json(response);
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateMemberAccess(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const controllerAccess = normalizeControllerAccess(
        Object.prototype.hasOwnProperty.call(req.body || {}, "controllerAccess")
          ? req.body.controllerAccess
          : req.body?.appAccess,
        "",
      );
      if (!controllerAccess) {
        throw httpError(400, "Choose a valid access level.");
      }
      const memberships = await listMembershipsForChurch(req.params.churchId);
      const targetMembership = memberships.find(
        (membership) =>
          membership.userId === req.params.userId &&
          membership.status === "active",
      );
      if (!targetMembership) {
        throw httpError(404, "Membership not found");
      }
      if (targetMembership.role === "admin" && controllerAccess !== "full") {
        throw httpError(400, "Admins must keep full access.");
      }
      const accessRevision = req.body?.accessRevision;
      if (accessRevision !== undefined && (typeof accessRevision !== "string" || !accessRevision.trim())) {
        throw httpError(400, "Refresh access settings and try again.");
      }
      const updateResult = await updateMemberAccessSettings({
        churchId: req.params.churchId,
        userId: req.params.userId,
        actorUid: admin.user.uid,
        controllerAccess,
        permissions: req.body?.permissions,
        expectedRole: targetMembership.role,
        accessRevision,
      });
      const response = {
        success: true,
        authorizationPropagation: updateResult.authorizationPropagation,
      };
      return updateResult.authorizationPropagation?.status === "pending"
        ? res.status(202).json(response)
        : res.json(response);
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
        ...(error.code === "MEMBER_ACCESS_CONFLICT" ? { code: error.code } : {}),
      }));
    }
  },

  async requestAdminAccess(req, res) {
    try {
      await assertCsrf(req);
      const bootstrap = await requireHumanSession(req);
      if (bootstrap.churchId !== req.params.churchId) {
        throw httpError(403, "This request does not match the current church.");
      }
      if (bootstrap.role === "admin") {
        throw httpError(400, "This account already has admin access.");
      }
      const church = await getChurchById(req.params.churchId);
      if (!church) {
        throw httpError(404, "Church not found");
      }
      if (church.status !== CHURCH_STATUS_NEEDS_ADMIN) {
        throw httpError(
          400,
          "Admin recovery is only available when the church needs an admin.",
        );
      }
      const rawToken = `${createNumericCode()}-${crypto.randomUUID()}`;
      const requestId = createId("recovery");
      const request = {
        requestId,
        churchId: church.churchId,
        requesterUid: bootstrap.user.uid,
        requesterEmail: bootstrap.user.email,
        status: "pending",
        tokenHash: hashValue(rawToken),
        createdAt: nowIso(),
        expiresAt: new Date(Date.now() + RECOVERY_TTL_MS).toISOString(),
        approvedAt: null,
        approvedBy: null,
      };
      await setDoc(COLLECTIONS.adminRecoveryRequests, requestId, request);
      if (church.recoveryEmail) {
        const recoveryLink = buildRecoveryUrl(rawToken);
        const adminRecoveryEmail = await renderAdminRecoveryRequestEmail({
          requesterEmail: bootstrap.user.email,
          churchName: church.name,
          recoveryUrl: recoveryLink,
        });
        await sendEmail({
          to: church.recoveryEmail,
          subject: "WorshipSync admin access requested",
          textBody: adminRecoveryEmail.text,
          htmlBody: adminRecoveryEmail.html,
          fromEmail: resendFromEmail,
          tags: {
            category: "admin_recovery_request",
            churchId: church.churchId,
            requestId,
            requesterUid: bootstrap.user.uid,
          },
        });
      }
      await addSecurityEvent({
        type: "admin_recovery_requested",
        churchId: church.churchId,
        userId: bootstrap.user.uid,
        requestId,
      });
      return res.json({ success: true, requestId });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async confirmRecovery(req, res) {
    try {
      enforceRateLimit({
        scope: "recovery-confirm",
        key: `${getClientIp(req)}:${hashValue(req.body?.token || "")}`,
        limit: 10,
        windowMs: 30 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      const token = req.body?.token || "";
      if (!token) {
        throw httpError(400, "Recovery token is required.");
      }
      const request = await findDocByTokenHash(
        COLLECTIONS.adminRecoveryRequests,
        token,
      );
      if (!request || request.status !== "pending") {
        throw httpError(400, "This recovery request is not active.");
      }
      if (new Date(request.expiresAt).getTime() < Date.now()) {
        await setDoc(
          COLLECTIONS.adminRecoveryRequests,
          request.requestId,
          { status: "expired" },
          { merge: true },
        );
        throw httpError(400, "This recovery request has expired.");
      }
      await approveRecoveryRequest(request);
      return res.json({ success: true, churchId: request.churchId });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async recoverAdmin(req, res) {
    try {
      enforceRateLimit({
        scope: "support-recover",
        key: `${getClientIp(req)}:${normalizeEmail(req.body?.email || "")}`,
        limit: 20,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });

      const supportClaims = await verifySupportPrincipal(req);
      const church = await getChurchById(req.params.churchId);
      if (!church) {
        throw httpError(404, "Church not found");
      }
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        throw httpError(400, "Email is required.");
      }

      let user = await getUserByEmail(email);
      if (!user) {
        const auth = requireFirebaseAdmin();
        const tempPassword = randomSecret(18);
        const created = await auth.createUser({
          email,
          password: tempPassword,
          displayName: String(req.body?.displayName || email).trim(),
        });
        user = await upsertUserProfile({
          uid: created.uid,
          email,
          displayName: created.displayName || email,
        });
      }

      await supportRecoverAdminMembership({
        churchId: req.params.churchId,
        userId: user.uid,
      });

      try {
        const auth = requireFirebaseAdmin();
        const resetLink = await auth.generatePasswordResetLink(email);
        const hostedResetUrl = buildResetUrlFromFirebaseLink(resetLink);
        const accountRestoredEmail = await renderAccountRestoredEmail({
          churchName: church.name,
          resetUrl: hostedResetUrl,
        });
        await sendEmail({
          to: email,
          subject: "Your WorshipSync account has been restored",
          textBody: accountRestoredEmail.text,
          htmlBody: accountRestoredEmail.html,
          fromEmail: resendFromEmail,
          tags: {
            category: "support_admin_recovered",
            churchId: req.params.churchId,
            userId: user.uid,
          },
        });
      } catch (error) {
        logAuthEvent("warn", "support-recover.reset-link.failed", {
          email,
          message: error.message,
        });
      }

      await addSecurityEvent({
        type: "support_admin_recovered",
        churchId: req.params.churchId,
        userId: user.uid,
        approvedBy: supportClaims.uid,
      });
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async resendChurchInvite(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const inviteId = String(req.params.inviteId || "").trim();
      if (!inviteId) {
        throw httpError(400, "Invite id is required.");
      }
      const invite = await getDoc(COLLECTIONS.invites, inviteId);
      if (!invite || invite.churchId !== req.params.churchId) {
        throw httpError(404, "Invite not found.");
      }
      if (invite.status === "accepted" || invite.acceptedAt) {
        throw httpError(400, "Accepted invites cannot be resent.");
      }
      if (invite.status === "revoked") {
        throw httpError(400, "Revoked invites cannot be resent.");
      }
      if (invite.status !== "pending" && !isInviteExpired(invite)) {
        throw httpError(400, "Only active or expired invites can be resent.");
      }
      enforceRateLimit({
        scope: "invite-resend",
        key: `${req.params.churchId}:${invite.email}`,
        limit: 5,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });
      const pendingToken = decryptPendingInviteToken(invite.pendingResendToken);
      const canReusePendingToken =
        pendingToken &&
        invite.pendingResendToken &&
        invite.tokenHash === hashValue(pendingToken) &&
        !isInviteExpired(invite);
      const rawToken = canReusePendingToken
        ? pendingToken
        : `${createNumericCode()}-${crypto.randomUUID()}`;
      const sentAt = nowIso();
      const invitePatch = {
        status: "pending",
        tokenHash: hashValue(rawToken),
        expiresAt: canReusePendingToken
          ? invite.expiresAt
          : new Date(Date.now() + INVITE_TTL_MS).toISOString(),
        lastSentAt: sentAt,
        pendingResendToken: encryptPendingInviteToken(rawToken),
      };
      const church = await getChurchById(req.params.churchId);
      if (!church) {
        throw httpError(404, "Church not found");
      }
      const churchNameTrimmed = church.name ? String(church.name).trim() : "";
      const churchName = churchNameTrimmed || "your church";
      const inviteEmail = await renderInviteEmail(buildInviteUrl(rawToken), {
        churchName,
      });
      // Commit before delivery: the provider may accept the message even if a
      // later Firestore write fails, so no post-delivery commit may be needed.
      const refreshedInvite = await updateInviteForResend({
        churchId: req.params.churchId,
        inviteId,
        patch: invitePatch,
        expectedTokenHash: invite.tokenHash,
      });
      await sendEmail({
        to: invite.email,
        subject: `${churchNameTrimmed || "Your church"} invites you to join WorshipSync`,
        textBody: inviteEmail.text,
        htmlBody: inviteEmail.html,
        tags: {
          category: "church_invite",
          churchId: req.params.churchId,
          inviteId,
          role: invite.role,
        },
      });
      try {
        await clearPendingInviteToken({
          churchId: req.params.churchId,
          inviteId,
          tokenHash: invitePatch.tokenHash,
        });
      } catch (error) {
        logAuthEvent("warn", "invite_resend.pending_token_cleanup_failed", {
          inviteId,
          message: error.message,
        });
      }
      await addSecurityEvent({
        type: "invite_resent",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        inviteId,
        email: invite.email || null,
      });
      return res.json({
        success: true,
        invite: sanitizeInviteWithEffectiveStatus(refreshedInvite),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
        ...(error.existingInvite
          ? { existingInvite: error.existingInvite }
          : {}),
      }));
    }
  },

  async startDevicePairingRequest(req, res) {
    try {
      enforceRateLimit({
        scope: "device-pairing-start",
        key: getClientIp(req),
        limit: 12,
        windowMs: 15 * 60 * 1000,
        blockMs: 15 * 60 * 1000,
      });
      const kind = req.body?.kind;
      const platformType = req.body?.platformType || null;
      if (kind !== "workstation" && kind !== "display")
        throw httpError(400, "A valid device type is required.");
      if (
        kind === "workstation" &&
        platformType !== "electron" &&
        platformType !== "web"
      )
        throw httpError(400, "A valid workstation platform is required.");
      if (kind === "display" && platformType)
        throw httpError(400, "Displays do not use a workstation platform.");
      const requestId = createId("devicePairing");
      const requestSecret = randomSecret(24);
      const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
      await setDoc(COLLECTIONS.devicePairingRequests, requestId, {
        requestId,
        kind,
        platformType,
        secretHash: hashValue(requestSecret),
        status: DEVICE_PAIRING_STATUS_PENDING,
        createdAt: nowIso(),
        expiresAt,
        ttlExpireAt: devicePairingTtlExpireAt(expiresAt),
        approvedAt: null,
        approvedByUid: null,
        churchId: null,
        pairingId: null,
        expiredAt: null,
        failedAt: null,
      });
      return res.json({
        success: true,
        requestId,
        requestSecret,
        approvalUrl: buildDevicePairingApprovalUrl(requestId),
        status: DEVICE_PAIRING_STATUS_PENDING,
        expiresAt,
        pollIntervalMs: DEVICE_PAIRING_POLL_INTERVAL_MS,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not start device pairing.",
      });
    }
  },

  async getDevicePairingRequestStatus(req, res) {
    try {
      const requestId = String(req.body?.requestId || "").trim();
      const requestSecret = String(req.body?.requestSecret || "").trim();
      if (!requestId || !requestSecret)
        throw httpError(400, "Device pairing request and secret are required.");
      const request = await readDevicePairingRequestForSecret({
        requestId,
        requestSecret,
      });
      const payload = {
        success: true,
        status: request.status || DEVICE_PAIRING_STATUS_PENDING,
        expiresAt: request.expiresAt,
      };
      return res.json(payload);
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not load device pairing status.",
      });
    }
  },

  async getDevicePairingRequest(req, res) {
    try {
      await requireHumanSession(req);
      const request = await expireDevicePairingRequestIfNeeded(
        await getDoc(COLLECTIONS.devicePairingRequests, req.params.requestId),
      );
      if (!request)
        throw httpError(404, "This device pairing request was not found.");
      return res.json({
        success: true,
        request: {
          requestId: request.requestId,
          kind: request.kind,
          platformType: request.platformType || null,
          status: request.status,
          createdAt: request.createdAt,
          expiresAt: request.expiresAt,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: error.message || "Could not load device pairing request.",
      });
    }
  },

  async approveDevicePairingRequest(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const requestId = String(req.params.requestId || "").trim();
      const issue = (request) =>
        request.kind === "workstation"
          ? createWorkstationPairingRecord({
              churchId: req.params.churchId,
              createdByUid: admin.user.uid,
              body: { ...req.body, platformType: request.platformType },
            })
          : createDisplayPairingRecord({
              churchId: req.params.churchId,
              createdByUid: admin.user.uid,
              body: req.body,
            });
      const db = requireFirestore();
      let issued;
      if (db) {
        issued = await db.runTransaction(async (transaction) => {
          const requestRef = db
            .collection(COLLECTIONS.devicePairingRequests)
            .doc(requestId);
          const snapshot = await transaction.get(requestRef);
          if (!snapshot.exists)
            throw httpError(404, "This device pairing request was not found.");
          const request = { id: snapshot.id, ...snapshot.data() };
          if (isDevicePairingRequestExpired(request))
            throw httpError(
              400,
              "This device pairing request has expired. Generate a new QR code.",
            );
          if (request.status !== DEVICE_PAIRING_STATUS_PENDING)
            throw httpError(
              409,
              "This device pairing request has already been approved.",
            );
          const result = issue(request);
          transaction.create(
            db.collection(result.collection).doc(result.pairing.pairingId),
            result.pairing,
          );
          transaction.update(requestRef, {
            status: DEVICE_PAIRING_STATUS_AWAITING_EXCHANGE,
            approvedAt: nowIso(),
            approvedByUid: admin.user.uid,
            churchId: req.params.churchId,
            pairingId: result.pairing.pairingId,
            ttlExpireAt: devicePairingTtlExpireAt(request.expiresAt),
          });
          return { request, result };
        });
      } else {
        issued = await serializeDevicePairingApproval(requestId, async () => {
          const request = await expireDevicePairingRequestIfNeeded(
            await getDoc(COLLECTIONS.devicePairingRequests, requestId),
          );
          if (!request)
            throw httpError(404, "This device pairing request was not found.");
          if (request.status !== DEVICE_PAIRING_STATUS_PENDING)
            throw httpError(
              409,
              "This device pairing request has already been approved.",
            );
          const result = issue(request);
          await setDoc(
            result.collection,
            result.pairing.pairingId,
            result.pairing,
          );
          await setDoc(
            COLLECTIONS.devicePairingRequests,
            requestId,
            {
              status: DEVICE_PAIRING_STATUS_AWAITING_EXCHANGE,
              approvedAt: nowIso(),
              approvedByUid: admin.user.uid,
              churchId: req.params.churchId,
              pairingId: result.pairing.pairingId,
            },
            { merge: true },
          );
          return { request, result };
        });
      }
      await addSecurityEvent({
        type: `${issued.request.kind}_device_pairing_approved`,
        churchId: req.params.churchId,
        userId: admin.user.uid,
        pairingId: issued.result.pairing.pairingId,
        requestId,
      });
      return res.json({
        success: true,
        request: {
          requestId,
          kind: issued.request.kind,
          status: DEVICE_PAIRING_STATUS_AWAITING_EXCHANGE,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message || "Could not approve device pairing.",
      }));
    }
  },

  async exchangeDevicePairingRequest(req, res) {
    try {
      const requestId = String(req.body?.requestId || "").trim();
      const requestSecret = String(req.body?.requestSecret || "").trim();
      if (!requestId || !requestSecret)
        throw httpError(400, "Device pairing request and secret are required.");
      enforceRateLimit({
        scope: "device-pairing-exchange",
        key: `${getClientIp(req)}:${hashValue(requestId)}`,
        limit: 10,
        windowMs: 30 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      const platformType = req.body?.platformType;
      const db = requireFirestore();
      const payload = db
        ? await redeemDevicePairingRequestFirestore({
            requestId,
            requestSecret,
            platformType,
          })
        : await enqueueMemoryPairingRedeem(hashValue(requestId), () =>
            redeemDevicePairingRequestMemory({
              requestId,
              requestSecret,
              platformType,
            }),
          );
      if (payload.kind === "workstation" && platformType === "web") {
        const church = await getChurchById(payload.pairingChurchId);
        if (church) {
          const bootstrap = await establishWorkstationSession({
            req,
            church,
            workstation: { deviceId: payload.deviceId, ...payload.device },
          });
          await addSecurityEvent({
            type: "workstation_pairing_redeemed",
            churchId: payload.pairingChurchId,
            deviceId: payload.deviceId,
            mode: "session",
          });
          return res.json({
            success: true,
            credential: payload.credential,
            sessionEstablished: true,
            bootstrap,
            device: sanitizeWorkstationDeviceForClient({
              deviceId: payload.deviceId,
              ...payload.device,
            }),
          });
        }
      }
      await addSecurityEvent({
        type: `${payload.kind}_pairing_redeemed`,
        churchId: payload.pairingChurchId,
        deviceId: payload.deviceId,
        mode: payload.kind === "workstation" ? "credential" : undefined,
      });
      return res.json({
        success: true,
        credential: payload.credential,
        device:
          payload.kind === "workstation"
            ? sanitizeWorkstationDeviceForClient({
                deviceId: payload.deviceId,
                ...payload.device,
              })
            : sanitizeDisplayDeviceForClient({
                deviceId: payload.deviceId,
                ...payload.device,
              }),
      });
    } catch (error) {
      return res
        .status(error.statusCode || 500)
        .json({ success: false, errorMessage: error.message });
    }
  },

  async createWorkstationPairing(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      enforceRateLimit({
        scope: "workstation-pairing-create",
        key: `${req.params.churchId}:${admin.user.uid}`,
        limit: 20,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });
      const { rawToken, pairing } = createWorkstationPairingRecord({
        churchId: req.params.churchId,
        createdByUid: admin.user.uid,
        body: req.body,
      });
      await setDoc(COLLECTIONS.workstationPairings, pairing.pairingId, pairing);
      await addSecurityEvent({
        type: "workstation_pairing_created",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        pairingId: pairing.pairingId,
      });
      return res.json({
        success: true,
        pairing: {
          ...sanitizePairingForClient(pairing),
          token: rawToken,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async redeemWorkstationPairing(req, res) {
    try {
      enforceRateLimit({
        scope: "workstation-redeem",
        key: `${getClientIp(req)}:${hashValue(req.body?.token || "")}`,
        limit: 10,
        windowMs: 30 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      const token = req.body?.token || "";
      if (!token) {
        throw httpError(400, "Pairing token is required.");
      }
      const platformTypeFromBody = req.body?.platformType;
      const db = requireFirestore();
      const payload = db
        ? await redeemWorkstationPairingFirestore(token, platformTypeFromBody)
        : await enqueueMemoryPairingRedeem(hashValue(token), () =>
            redeemWorkstationPairingMemory(token, platformTypeFromBody),
          );

      const { credential, deviceId, workstation, pairingChurchId } = payload;
      await dispatchAuthorizationOutboxBestEffort(payload.authorizationOutboxEventId);
      const church = await getChurchById(pairingChurchId);
      if (req.body?.platformType === "web" && church) {
        const bootstrap = await establishWorkstationSession({
          req,
          church,
          workstation: { deviceId, ...workstation },
        });
        await addSecurityEvent({
          type: "workstation_pairing_redeemed",
          churchId: pairingChurchId,
          deviceId,
          mode: "session",
        });
        return res.json({
          success: true,
          credential,
          sessionEstablished: true,
          bootstrap,
          device: sanitizeWorkstationDeviceForClient({
            deviceId,
            ...workstation,
          }),
        });
      }

      await addSecurityEvent({
        type: "workstation_pairing_redeemed",
        churchId: pairingChurchId,
        deviceId,
        mode: "credential",
      });
      return res.json({
        success: true,
        credential,
        device: sanitizeWorkstationDeviceForClient({
          deviceId,
          ...workstation,
        }),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async listWorkstations(req, res) {
    try {
      await requireAdminSession(req, req.params.churchId);
      const workstations = await queryDocs(
        COLLECTIONS.workstationDevices,
        [{ field: "churchId", value: req.params.churchId }],
        { limit: 200 },
      );
      return res.json({
        success: true,
        workstations: workstations.map((item) =>
          sanitizeWorkstationDeviceForClient({ deviceId: item.id, ...item }),
        ),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async revokeWorkstation(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const workstation = await getDoc(
        COLLECTIONS.workstationDevices,
        req.params.deviceId,
      );
      if (!workstation || workstation.churchId !== req.params.churchId) {
        throw httpError(404, "Workstation not found");
      }
      const result = await updateDeviceAuthorization({
        collectionName: COLLECTIONS.workstationDevices,
        deviceId: req.params.deviceId,
        churchId: req.params.churchId,
        actorUid: admin.user.uid,
        changes: { revokedAt: nowIso(), revokedBy: admin.user.uid, status: "revoked" },
        auditType: "workstation_revoked",
      });
      if (result.propagationStatus === "pending") {
        return res.status(202).json({
          success: true,
          authorizationPropagation: { status: "pending", eventId: result.eventId },
        });
      }
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async unlinkWorkstation(req, res) {
    try {
      if (req.session?.auth?.sessionKind === SESSION_KIND_WORKSTATION) {
        await assertCsrf(req);
      }
      const workstation = await resolveAuthenticatedWorkstation(req);
      if (req.params.deviceId !== workstation.deviceId) {
        throw httpError(403, "That workstation is not available.");
      }
      const revokedAt = nowIso();
      const result = await updateDeviceAuthorization({
        collectionName: COLLECTIONS.workstationDevices,
        deviceId: workstation.deviceId,
        churchId: workstation.churchId,
        changes: {
          lastOperatorName: null,
          lastSeenAt: revokedAt,
          revokedAt,
          revokedBy: null,
          status: "revoked",
        },
        auditType: "workstation_unlinked",
      });
      if (
        req.session?.auth?.sessionKind === SESSION_KIND_WORKSTATION &&
        req.session.auth.deviceId === workstation.deviceId
      ) {
        await destroySession(req);
        res.clearCookie(sessionCookieName, {
          path: process.env.AUTH_COOKIE_PATH || "/",
          domain: process.env.AUTH_COOKIE_DOMAIN || undefined,
        });
      }
      if (result.propagationStatus === "pending") {
        return res.status(202).json({
          success: true,
          authorizationPropagation: { status: "pending", eventId: result.eventId },
        });
      }
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateWorkstationOperator(req, res) {
    try {
      if (req.session?.auth?.sessionKind === SESSION_KIND_WORKSTATION) {
        await assertCsrf(req);
      }
      const workstation = await resolveAuthenticatedWorkstation(req);
      const operatorName = String(req.body?.operatorName || "").trim();
      const now = nowIso();
      if (operatorName) {
        await setDoc(
          COLLECTIONS.workstationDevices,
          workstation.deviceId,
          {
            lastOperatorName: operatorName,
            lastSeenAt: now,
          },
          { merge: true },
        );
      } else {
        await setDoc(
          COLLECTIONS.workstationDevices,
          workstation.deviceId,
          {
            lastOperatorName: null,
            lastSeenAt: now,
          },
          { merge: true },
        );
      }
      return res.json({
        success: true,
        workstation: sanitizeWorkstationDeviceForClient({
          ...workstation,
          lastOperatorName: operatorName || null,
          lastSeenAt: now,
        }),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async createDisplayPairing(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      enforceRateLimit({
        scope: "display-pairing-create",
        key: `${req.params.churchId}:${admin.user.uid}`,
        limit: 20,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });
      const { rawToken, pairing } = createDisplayPairingRecord({
        churchId: req.params.churchId,
        createdByUid: admin.user.uid,
        body: req.body,
      });
      await setDoc(COLLECTIONS.displayPairings, pairing.pairingId, pairing);
      await addSecurityEvent({
        type: "display_pairing_created",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        pairingId: pairing.pairingId,
      });
      return res.json({
        success: true,
        pairing: {
          ...sanitizePairingForClient(pairing),
          token: rawToken,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async sendPairingCodeEmail(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      enforceRateLimit({
        scope: "pairing-code-email",
        key: `${req.params.churchId}:${admin.user.uid}`,
        limit: 40,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
      });
      const kind = req.body?.kind;
      const token = String(req.body?.token || "");
      const to = req.body?.to;
      if (kind !== "workstation" && kind !== "display") {
        throw httpError(400, "Invalid pairing type.");
      }
      if (!token) {
        throw httpError(400, "Pairing token is required.");
      }
      const collection =
        kind === "workstation"
          ? COLLECTIONS.workstationPairings
          : COLLECTIONS.displayPairings;
      const pairing = await findDocByTokenHash(collection, token);
      if (!pairing || pairing.churchId !== req.params.churchId) {
        throw httpError(400, "That code isn't valid. Generate a new one.");
      }
      if (pairing.status !== "pending") {
        throw httpError(400, "That code isn't valid. Generate a new one.");
      }
      if (new Date(pairing.expiresAt).getTime() < Date.now()) {
        throw httpError(400, "That code expired. Generate a new one.");
      }
      const church = await getChurchById(req.params.churchId);
      if (!church) {
        throw httpError(404, "Church not found");
      }
      await sendPairingSetupEmailInternal({
        to,
        kind,
        churchName: church.name || "",
        label: pairing.label,
        token,
      });
      await addSecurityEvent({
        type: "pairing_code_emailed",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        pairingId: pairing.pairingId,
      });
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async redeemDisplayPairing(req, res) {
    try {
      enforceRateLimit({
        scope: "display-redeem",
        key: `${getClientIp(req)}:${hashValue(req.body?.token || "")}`,
        limit: 10,
        windowMs: 30 * 60 * 1000,
        blockMs: 30 * 60 * 1000,
      });
      const token = req.body?.token || "";
      if (!token) {
        throw httpError(400, "Pairing token is required.");
      }
      const db = requireFirestore();
      const payload = db
        ? await redeemDisplayPairingFirestore(token)
        : await enqueueMemoryPairingRedeem(hashValue(token), () =>
            redeemDisplayPairingMemory(token),
          );

      const { credential, deviceId, display, pairingChurchId } = payload;
      await dispatchAuthorizationOutboxBestEffort(payload.authorizationOutboxEventId);
      await addSecurityEvent({
        type: "display_pairing_redeemed",
        churchId: pairingChurchId,
        deviceId,
      });
      return res.json({
        success: true,
        credential,
        device: sanitizeDisplayDeviceForClient({ deviceId, ...display }),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async listDisplayDevices(req, res) {
    try {
      await requireAdminSession(req, req.params.churchId);
      const displayDevices = await queryDocs(
        COLLECTIONS.displayDevices,
        [{ field: "churchId", value: req.params.churchId }],
        { limit: 200 },
      );
      return res.json({
        success: true,
        displayDevices: displayDevices.map((item) =>
          sanitizeDisplayDeviceForClient({ deviceId: item.id, ...item }),
        ),
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async updateDisplayDeviceSettings(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const display = await getDoc(
        COLLECTIONS.displayDevices,
        req.params.deviceId,
      );
      if (!display || display.churchId !== req.params.churchId) {
        throw httpError(404, "Display not found");
      }
      const settings = sanitizeDisplaySettings(req.body?.settings);
      // sanitize returns null when nothing survived validation. Merging that in
      // wrote `settings: null`, wiping every override on the screen — including
      // isHeadless — on a malformed or empty request. Reject instead.
      if (!settings) {
        throw httpError(400, "No display settings to save.");
      }
      await setDoc(
        COLLECTIONS.displayDevices,
        req.params.deviceId,
        { settings },
        { merge: true },
      );
      await addSecurityEvent({
        type: "display_settings_updated",
        churchId: req.params.churchId,
        userId: admin.user.uid,
        deviceId: req.params.deviceId,
      });
      return res.json({ success: true, settings });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },

  async revokeDisplayDevice(req, res) {
    try {
      await assertCsrf(req);
      const admin = await requireAdminSession(req, req.params.churchId);
      const display = await getDoc(
        COLLECTIONS.displayDevices,
        req.params.deviceId,
      );
      if (!display || display.churchId !== req.params.churchId) {
        throw httpError(404, "Display not found");
      }
      const result = await updateDeviceAuthorization({
        collectionName: COLLECTIONS.displayDevices,
        deviceId: req.params.deviceId,
        churchId: req.params.churchId,
        actorUid: admin.user.uid,
        changes: { revokedAt: nowIso(), revokedBy: admin.user.uid, status: "revoked" },
        auditType: "display_revoked",
      });
      if (result.propagationStatus === "pending") {
        return res.status(202).json({
          success: true,
          authorizationPropagation: { status: "pending", eventId: result.eventId },
        });
      }
      return res.json({ success: true });
    } catch (error) {
      return res.status(error.statusCode || 500).json(serializeAuthError(error, {
        errorMessage: error.message,
      }));
    }
  },
};

export const getServerFirestore = () => requireFirestore();

export const getServerRealtimeDatabase = () => requireRealtimeDatabase();

export const assertServerCsrf = (req) => assertCsrf(req);
