import crypto from "node:crypto";

export const SCHEDULE_EMAIL_REVIEW_TTL_MS = 5 * 60_000;

const compareText = (left, right) => String(left || "") < String(right || "") ? -1
  : String(left || "") > String(right || "") ? 1 : 0;

const serviceTime = (value) => {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
};

/** Canonicalize approved assignment rows before grouping, fingerprinting, or rendering. */
export const canonicalScheduleEmailSlots = (slots = []) => [...(Array.isArray(slots) ? slots : [])]
  .sort((left, right) => serviceTime(left?.startsAt) - serviceTime(right?.startsAt) ||
    compareText(left?.occurrenceId, right?.occurrenceId) || compareText(left?.cellKey, right?.cellKey) ||
    compareText(left?.assignmentGeneration, right?.assignmentGeneration) ||
    compareText(left?.assignmentCreatedAt, right?.assignmentCreatedAt));

/** Group canonical slots exactly as the schedule assignment email presents them. */
export const canonicalScheduleEmailAssignments = (slots = []) => {
  const groups = new Map();
  for (const slot of canonicalScheduleEmailSlots(slots)) {
    const occurrenceId = String(slot?.occurrenceId || "");
    const current = groups.get(occurrenceId) || {
      occurrenceId,
      serviceName: slot?.serviceName || "Service",
      startsAt: slot?.startsAt || "",
      positionNames: [],
      assignmentKeys: [],
    };
    current.positionNames.push(slot?.positionName || "Volunteer position");
    current.assignmentKeys.push({ cellKey: String(slot?.cellKey || ""),
      assignmentGeneration: String(slot?.assignmentGeneration || "") });
    groups.set(occurrenceId, current);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    positionNames: [...new Set(group.positionNames)].sort(compareText),
    assignmentKeys: group.assignmentKeys.sort((left, right) => compareText(left.cellKey, right.cellKey) ||
      compareText(left.assignmentGeneration, right.assignmentGeneration)),
  })).sort((left, right) => serviceTime(left.startsAt) - serviceTime(right.startsAt) ||
    compareText(left.occurrenceId, right.occurrenceId));
};

/** Fingerprint meaningful review and dispatch content with deterministic assignment ordering. */
export const scheduleEmailMessageFingerprint = ({ secret, templateVersion, churchName, teamName,
  memberFirstName, timeZone, slots }) => scheduleEmailReviewFingerprint({ secret, value: {
  templateVersion: String(templateVersion || ""),
  churchName: String(churchName || "WorshipSync"),
  teamName: String(teamName || ""),
  memberFirstName: String(memberFirstName || ""),
  timeZone: String(timeZone || ""),
  assignments: canonicalScheduleEmailAssignments(slots),
} });

export const isScheduleEmailRosterMemberOwned = (member, churchId) => Boolean(member &&
  member.churchId === churchId && !member.archivedAt && !["inactive", "archived"].includes(member.status));

export const isScheduleEmailTeamMemberActive = (team, member, memberId) => Boolean(
  team && Array.isArray(team.memberIds) && team.memberIds.includes(memberId) &&
  !(member?.teamMemberships?.[team.teamId]?.active === false ||
    member?.teamMemberships?.[team.teamId]?.status === "inactive"));

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};

export const scheduleEmailReviewSnapshot = (schedule = {}) => crypto.createHash("sha256")
  .update(JSON.stringify(stableValue({
    scheduleId: schedule.scheduleId || "",
    churchId: schedule.churchId || "",
    teamId: schedule.teamId || "",
    published: schedule.published !== false,
    assignments: schedule.assignments || {},
    primaryAssignmentCreatedAt: schedule.primaryAssignmentCreatedAt || {},
    occurrences: schedule.occurrences || [],
    guests: schedule.guests || [],
  })))
  .digest("base64url");

export const legacyScheduleEmailReviewSnapshot = (schedule = {}) => crypto.createHash("sha256")
  .update(JSON.stringify(stableValue({
    scheduleId: schedule.scheduleId || "",
    churchId: schedule.churchId || "",
    teamId: schedule.teamId || "",
    updatedAt: schedule.updatedAt || "",
    published: schedule.published !== false,
    name: schedule.name || "",
    startDate: schedule.startDate || "",
    endDate: schedule.endDate || "",
    assignments: schedule.assignments || {},
    primaryAssignmentCreatedAt: schedule.primaryAssignmentCreatedAt || {},
    occurrences: schedule.occurrences || [],
    guests: schedule.guests || [],
  })))
  .digest("base64url");

export const scheduleEmailReviewFingerprint = ({ secret, value }) => {
  if (!secret) throw new Error("A schedule email review fingerprint requires a signing secret.");
  return crypto.createHmac("sha256", secret)
    .update(JSON.stringify(stableValue(value || {})))
    .digest("base64url");
};

export const scheduleEmailDestinationFingerprint = ({ secret, email }) => scheduleEmailReviewFingerprint({
  secret,
  value: { destination: String(email || "").trim().toLowerCase() },
});

const signatureFor = (encodedPayload, secret) => crypto.createHmac("sha256", secret)
  .update(encodedPayload)
  .digest("base64url");

export const createScheduleEmailReviewToken = ({ secret, payload, now = Date.now() }) => {
  if (!secret || !payload?.churchId || !payload?.scheduleId || !payload?.actorUid ||
      !payload?.scheduleSnapshot || !payload?.reviewId || !payload?.reviewFingerprint ||
      !Array.isArray(payload?.memberIds) || payload.memberIds.length === 0) {
    throw new Error("A schedule email review token requires a complete selected audience.");
  }
  const normalized = {
    v: 2,
    churchId: String(payload.churchId),
    scheduleId: String(payload.scheduleId),
    actorUid: String(payload.actorUid),
    scheduleSnapshot: String(payload.scheduleSnapshot),
    reviewId: String(payload.reviewId),
    reviewFingerprint: String(payload.reviewFingerprint),
    channel: "email",
    memberIds: [...new Set(payload.memberIds.map((value) => String(value || "").trim()).filter(Boolean))].sort(),
    expiresAt: now + SCHEDULE_EMAIL_REVIEW_TTL_MS,
  };
  if (!normalized.memberIds.length || normalized.memberIds.length > 200) {
    throw new Error("The selected schedule email audience is outside the supported limit.");
  }
  const encodedPayload = Buffer.from(JSON.stringify(normalized)).toString("base64url");
  return `${encodedPayload}.${signatureFor(encodedPayload, secret)}`;
};

export const verifyScheduleEmailReviewToken = ({ token, secret, now = Date.now(), allowExpired = false }) => {
  if (typeof token !== "string" || !secret) return null;
  const [encodedPayload, suppliedSignature, extra] = token.split(".");
  if (!encodedPayload || !suppliedSignature || extra !== undefined) return null;
  const expectedSignature = signatureFor(encodedPayload, secret);
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (![1, 2].includes(payload?.v) || !payload.churchId || !payload.scheduleId || !payload.actorUid ||
        !payload.scheduleSnapshot || !Array.isArray(payload.memberIds) || !payload.memberIds.length ||
        payload.memberIds.length > 200 || !Number.isFinite(payload.expiresAt) ||
        (!allowExpired && payload.expiresAt <= now)) return null;
    if (payload.v === 2 && (!payload.reviewId || !payload.reviewFingerprint || payload.channel !== "email")) return null;
    return payload;
  } catch {
    return null;
  }
};
