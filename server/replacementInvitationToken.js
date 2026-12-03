import crypto from "node:crypto";

const PURPOSE = "replacement-invitation-v1";
const FIELDS = ["invitationId", "churchId", "memberId"];
const configuredSecret = String(
  process.env.AUTH_REPLACEMENT_INVITATION_TOKEN_SECRET || process.env.AUTH_SESSION_SECRET || "",
).trim();
const productionSecret = process.env.NODE_ENV === "production" && configuredSecret !== "dev-auth-secret"
  ? configuredSecret
  : "";
export const replacementInvitationTokenSecret = process.env.NODE_ENV === "production"
  ? productionSecret
  : configuredSecret || "dev-auth-secret";
const encode = (value) => Buffer.from(String(value ?? "")).toString("base64url");
const decode = (value) => Buffer.from(value, "base64url").toString();
const canonical = (payload, expiresAtMs) =>
  ["ri", PURPOSE, ...FIELDS.map((field) => encode(payload?.[field])), String(expiresAtMs)].join(".");
const sign = (secret, body) => crypto.createHmac("sha256", secret).update(body).digest("base64url");

/** A link credential that can only address one replacement invitation and candidate. */
export const createReplacementInvitationToken = (secret, payload, expiresAtMs) => {
  if (!String(secret || "").trim() || FIELDS.some((field) => !String(payload?.[field] || "").trim()) || !Number.isFinite(expiresAtMs)) {
    throw new TypeError("A replacement invitation token needs an invitation, church, member, and expiry.");
  }
  const body = canonical(payload, expiresAtMs);
  return `${body}.${sign(secret, body)}`;
};

export const createReplacementInvitationResponseUrl = ({
  payload,
  expiresAtMs,
  appBaseUrl = process.env.AUTH_APP_BASE_URL?.replace(/\/$/, "") || "https://www.worshipsync.net",
}) => {
  const token = createReplacementInvitationToken(replacementInvitationTokenSecret, payload, expiresAtMs);
  return String(appBaseUrl).replace(/\/$/, "") + "/schedule-response/" + encodeURIComponent(token);
};

export const readReplacementInvitationToken = (secret, token, nowMs = Date.now()) => {
  if (!String(secret || "").trim()) return { valid: false, reason: "unconfigured" };
  const parts = String(token || "").split(".");
  if (parts.length !== FIELDS.length + 4 || parts[0] !== "ri" || parts[1] !== PURPOSE) {
    return { valid: false, reason: "malformed" };
  }
  const body = parts.slice(0, -1).join(".");
  const expected = Buffer.from(sign(secret, body));
  const received = Buffer.from(parts.at(-1));
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return { valid: false, reason: "signature" };
  }
  const expiresAt = Number(parts[FIELDS.length + 2]);
  if (!Number.isFinite(expiresAt)) return { valid: false, reason: "malformed" };
  if (expiresAt <= nowMs) return { valid: false, reason: "expired" };
  const payload = {};
  FIELDS.forEach((field, index) => { payload[field] = decode(parts[index + 2]); });
  if (FIELDS.some((field) => !payload[field])) return { valid: false, reason: "malformed" };
  return { valid: true, payload, expiresAt };
};

