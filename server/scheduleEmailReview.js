import crypto from "node:crypto";

export const SCHEDULE_EMAIL_REVIEW_TTL_MS = 5 * 60_000;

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

export const verifyScheduleEmailReviewToken = ({ token, secret, now = Date.now() }) => {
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
        payload.memberIds.length > 200 || !Number.isFinite(payload.expiresAt) || payload.expiresAt <= now) return null;
    if (payload.v === 2 && (!payload.reviewId || !payload.reviewFingerprint || payload.channel !== "email")) return null;
    return payload;
  } catch {
    return null;
  }
};
