import crypto from "node:crypto";
import { normalizeUsPhoneNumber } from "./phoneNumber.js";

export const CHURCH_MESSAGING_REGISTRATION_STATUSES = [
  "not_configured",
  "pending",
  "approved",
  "blocked",
];

const AUDITABLE_FIELDS = new Set([
  "twilioAccountSid", "messagingServiceId", "senderPhoneNumber", "registrationStatus",
  "manualSmsEnabled", "providerVerification",
]);

const normalizeSid = (value, prefix) => {
  const sid = String(value || "").trim();
  return new RegExp(`^${prefix}[0-9a-fA-F]{32}$`).test(sid) ? sid : "";
};

const normalizePhone = (value) => {
  try { return normalizeUsPhoneNumber(value); } catch { return ""; }
};

const sanitizeMessagingAuditActor = (value) => {
  const actor = String(value || "").trim();
  const isShortPrincipal = /^[A-Za-z0-9._:-]{1,31}$/.test(actor);
  const isEmailPrincipal = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,190}$/.test(actor);
  return isShortPrincipal || isEmailPrincipal ? actor : "firebase-iam-operator";
};

const normalizeAuditHistory = (value) => Array.isArray(value) ? value.slice(-50).map((row) => {
  return {
    revision: Number.isSafeInteger(row?.revision) && row.revision >= 0 ? row.revision : 0,
    actor: sanitizeMessagingAuditActor(row?.actor),
    changedFields: Array.isArray(row?.changedFields)
      ? [...new Set(row.changedFields.filter((field) => AUDITABLE_FIELDS.has(field)))].slice(0, 10)
      : [],
    at: String(row?.at || "").slice(0, 40),
  };
}) : [];

export const safeChurchMessagingAuditActor = sanitizeMessagingAuditActor;

export const churchMessagingConfigurationFingerprint = (config) => {
  const identity = {
    accountSid: String(config?.twilioAccountSid || config?.providerAccountId || "").trim(),
    messagingServiceSid: String(config?.messagingServiceId || "").trim(),
    senderPhoneNumber: normalizePhone(config?.senderPhoneNumber),
  };
  return crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex");
};

export const normalizeChurchMessagingConfig = (value, churchId = "") => {
  if (!value || typeof value !== "object") return null;
  const normalizedChurchId = String(value.churchId || churchId || "").trim();
  if (!normalizedChurchId || value.provider !== "twilio") return null;

  const rawAccountSid = String(value.twilioAccountSid || value.providerAccountId || "").trim();
  const accountSid = rawAccountSid ? normalizeSid(rawAccountSid, "AC") : "";
  const rawServiceSid = String(value.messagingServiceId || "").trim();
  const messagingServiceId = rawServiceSid ? normalizeSid(rawServiceSid, "MG") : "";
  const senderPhoneNumber = normalizePhone(value.senderPhoneNumber);
  const registrationStatus = CHURCH_MESSAGING_REGISTRATION_STATUSES.includes(value.registrationStatus)
    ? value.registrationStatus
    : "not_configured";
  const revision = Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0;
  const configRevision = Number.isSafeInteger(value.configRevision) && value.configRevision >= 0
    ? value.configRevision
    : 0;
  const providerVerification = value.providerVerification && typeof value.providerVerification === "object"
    ? {
        status: value.providerVerification.status === "verified" ? "verified" : "needs_attention",
        accountSid: normalizeSid(value.providerVerification.accountSid, "AC"),
        messagingServiceId: value.providerVerification.messagingServiceId
          ? normalizeSid(value.providerVerification.messagingServiceId, "MG")
          : "",
        senderPhoneNumber: normalizePhone(value.providerVerification.senderPhoneNumber),
        senderPoolPhoneNumbers: Array.isArray(value.providerVerification.senderPoolPhoneNumbers)
          ? value.providerVerification.senderPoolPhoneNumbers.map(normalizePhone).filter(Boolean).slice(0, 20)
          : [],
        configurationFingerprint: /^[a-f0-9]{64}$/i.test(String(value.providerVerification.configurationFingerprint || ""))
          ? String(value.providerVerification.configurationFingerprint).toLowerCase()
          : "",
        inboundCallbackUrl: String(value.providerVerification.inboundCallbackUrl || "").trim(),
        inboundCallbackVerified: value.providerVerification.inboundCallbackVerified === true,
        configRevision: Number.isSafeInteger(value.providerVerification.configRevision)
          ? value.providerVerification.configRevision
          : -1,
        checkedAt: String(value.providerVerification.checkedAt || "").trim(),
        issue: String(value.providerVerification.issue || "").trim().slice(0, 240),
      }
    : null;

  return {
    churchId: normalizedChurchId,
    provider: "twilio",
    ...(accountSid ? { twilioAccountSid: accountSid } : rawAccountSid ? { invalidTwilioAccountSid: true } : {}),
    ...(messagingServiceId ? { messagingServiceId } : rawServiceSid ? { invalidMessagingServiceId: true } : {}),
    ...(senderPhoneNumber ? { senderPhoneNumber } : String(value.senderPhoneNumber || "").trim() ? { invalidSenderPhoneNumber: true } : {}),
    registrationStatus,
    manualSmsEnabled: value.manualSmsEnabled === true || (value.manualSmsEnabled === undefined && value.enabled === true),
    revision,
    configRevision,
    providerVerification,
    createdAt: String(value.createdAt || "").trim(),
    updatedAt: String(value.updatedAt || "").trim(),
    auditHistory: normalizeAuditHistory(value.auditHistory),
  };
};

export const getChurchMessagingConfigurationProblems = (config, { requireManualEnabled = true } = {}) => {
  const problems = [];
  if (!config || config.provider !== "twilio") return ["Twilio account configuration is missing."];
  if (!config.twilioAccountSid) problems.push("A valid Twilio account SID is required.");
  if (!config.senderPhoneNumber) problems.push("A valid dedicated sending number is required.");
  if (config.invalidMessagingServiceId) problems.push("The Messaging Service SID is invalid.");
  if (config.invalidSenderPhoneNumber) problems.push("The dedicated sending number is invalid.");
  const verification = config.providerVerification;
  if (!verification || verification.status !== "verified" ||
      verification.configRevision !== config.configRevision ||
      verification.configurationFingerprint !== churchMessagingConfigurationFingerprint(config) ||
      verification.accountSid !== config.twilioAccountSid ||
      verification.messagingServiceId !== (config.messagingServiceId || "") ||
      verification.senderPhoneNumber !== config.senderPhoneNumber ||
      verification.senderPoolPhoneNumbers.length !== 1 ||
      verification.senderPoolPhoneNumbers[0] !== config.senderPhoneNumber ||
      !verification.inboundCallbackVerified || !verification.inboundCallbackUrl) {
    problems.push("The Twilio account, service, and sender relationship needs verification.");
  }
  if (config.registrationStatus !== "approved") problems.push("Twilio registration is not approved.");
  if (requireManualEnabled && !config.manualSmsEnabled) problems.push("Manual SMS is disabled for this church.");
  return problems;
};

export const isChurchMessagingReady = (config, options) =>
  getChurchMessagingConfigurationProblems(config, options).length === 0;
