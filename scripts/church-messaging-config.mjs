import dotenv from "dotenv";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  getChurchMessagingStatusProjection,
  recordChurchMessagingProviderVerification,
  updateChurchMessagingConfiguration,
  verifyTwilioChurchMessagingConfiguration,
} from "../server/churchMessagingAdmin.js";
import { getTwilioServerReadiness } from "../server/smsProvider.js";
import { normalizeChurchMessagingConfig } from "../server/churchMessagingConfig.js";
import { schedulingSettingsIdFor } from "../server/schedulingCycles.js";

dotenv.config();

const args = process.argv.slice(2);
const getArgValue = (flag) => args.find((arg) => arg.startsWith(flag + "="))?.slice(flag.length + 1).trim() || "";
const hasFlag = (flag) => args.includes(flag);
const showHelp = () => console.log([
  "Manage a church's Twilio messaging configuration. This command does not create provider resources.",
  "",
  "Usage:",
  "  node scripts/church-messaging-config.mjs --project-id=<project> --church-id=<id> --show",
  "  node scripts/church-messaging-config.mjs --project-id=<project> --church-id=<id> --expected-revision=<n> [changes] [--apply]",
  "  node scripts/church-messaging-config.mjs --project-id=<project> --church-id=<id> --expected-revision=<n> --verify [--apply]",
  "",
  "Changes: --twilio-account-sid, --messaging-service-sid, --sender-phone-number,",
  "         --registration-status, --manual-sms-enabled=true|false",
  "",
  "Edits are previews unless --apply is set. Verification uses Twilio read-only endpoints.",
  "Every write requires --expected-revision and appends safe configuration audit history.",
  "--project-id must exactly match FIREBASE_PROJECT_ID from the operator environment.",
  "Firebase Admin access is governed by the operator environment's Google Cloud IAM permissions.",
].join("\n"));

if (hasFlag("--help")) {
  showHelp();
  process.exit(0);
}

const projectArguments = args.filter((arg) => arg.startsWith("--project-id="));
const churchArguments = args.filter((arg) => arg.startsWith("--church-id="));
if (projectArguments.length !== 1 || churchArguments.length !== 1) {
  console.error("Supply exactly one --project-id and one --church-id.");
  process.exit(2);
}
const projectId = getArgValue("--project-id");
const churchId = getArgValue("--church-id");
if (!projectId || !churchId) {
  console.error("--project-id and --church-id require non-empty values.");
  process.exit(2);
}
const requiredFirebaseEnv = ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"];
const missingFirebaseEnv = requiredFirebaseEnv.filter((key) => !process.env[key]);
if (missingFirebaseEnv.length) {
  console.error("Missing Firebase Admin configuration:", missingFirebaseEnv.join(", "));
  process.exit(2);
}
if (projectId !== String(process.env.FIREBASE_PROJECT_ID || "").trim()) {
  console.error("--project-id must exactly match FIREBASE_PROJECT_ID in the operator environment.");
  process.exit(2);
}

const app = getApps()[0] || initializeApp({
  credential: cert({
    projectId,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const db = getFirestore(app);
const configRef = db.collection("churchMessagingConfigs").doc(churchId);
const actor = String(process.env.PLATFORM_OPERATOR_ID || process.env.FIREBASE_CLIENT_EMAIL || "firebase-iam-operator");
const config = (await configRef.get()).data() || null;
const defaultsRef = db.collection("teamSchedulingAutomationSettings").doc(schedulingSettingsIdFor({ churchId }));
const defaults = (await defaultsRef.get()).data() || null;
const automaticSmsAuthorized = defaults?.automaticSmsDeliveryEnabled === true;
const currentRevision = Number.isSafeInteger(config?.revision) && config.revision >= 0 ? config.revision : 0;

if (hasFlag("--show")) {
  const normalized = normalizeChurchMessagingConfig(config, churchId);
  const verification = normalized?.providerVerification;
  const safeActor = (value) => {
    const actorValue = String(value || "firebase-iam-operator").slice(0, 160);
    return /^[A-Za-z0-9@._:-]+$/.test(actorValue) ? actorValue : "firebase-iam-operator";
  };
  console.log(JSON.stringify({
    projectId: process.env.FIREBASE_PROJECT_ID,
    messaging: getChurchMessagingStatusProjection({
      config,
      churchId,
      automaticSmsAuthorized,
      serverReadiness: getTwilioServerReadiness({ config: normalized, env: process.env }),
    }),
    configuration: normalized ? {
      twilioAccountSid: normalized.twilioAccountSid || "",
      messagingServiceId: normalized.messagingServiceId || "",
      senderPhoneNumber: normalized.senderPhoneNumber || "",
      registrationStatus: normalized.registrationStatus,
      manualSmsEnabled: normalized.manualSmsEnabled,
      revision: normalized.revision,
      configRevision: normalized.configRevision,
      providerVerification: verification ? {
        status: verification.status,
        accountSid: verification.accountSid,
        messagingServiceId: verification.messagingServiceId,
        senderPhoneNumber: verification.senderPhoneNumber,
        senderPoolPhoneNumbers: verification.senderPoolPhoneNumbers,
        inboundCallbackVerified: verification.inboundCallbackVerified,
        checkedAt: verification.checkedAt,
      } : null,
      auditHistory: normalized.auditHistory.map((row) => ({
        revision: Number.isSafeInteger(row?.revision) ? row.revision : 0,
        actor: safeActor(row?.actor),
        changedFields: Array.isArray(row?.changedFields)
          ? row.changedFields.filter((field) => ["twilioAccountSid", "messagingServiceId", "senderPhoneNumber", "registrationStatus", "manualSmsEnabled", "providerVerification"].includes(field)).slice(0, 10)
          : [],
        at: String(row?.at || "").slice(0, 40),
      })),
    } : null,
  }, null, 2));
  process.exit(0);
}

const expectedRevisionText = getArgValue("--expected-revision");
if (!expectedRevisionText || !/^\d+$/.test(expectedRevisionText)) {
  console.error("--expected-revision=<n> is required for a configuration change or verification.");
  process.exit(2);
}
const expectedRevision = Number(expectedRevisionText);
if (expectedRevision !== currentRevision) {
  console.error("Configuration revision is " + currentRevision + "; reload it and use that revision.");
  process.exit(3);
}

const changes = {};
for (const [flag, field] of [
  ["--twilio-account-sid", "twilioAccountSid"],
  ["--messaging-service-sid", "messagingServiceId"],
  ["--sender-phone-number", "senderPhoneNumber"],
  ["--registration-status", "registrationStatus"],
]) {
  const value = getArgValue(flag);
  if (value) changes[field] = value;
}
if (args.some((arg) => arg.startsWith("--manual-sms-enabled="))) {
  const value = getArgValue("--manual-sms-enabled");
  if (!["true", "false"].includes(value)) {
    console.error("--manual-sms-enabled must be true or false.");
    process.exit(2);
  }
  changes.manualSmsEnabled = value === "true";
}

const apply = hasFlag("--apply");
if (hasFlag("--verify")) {
  const verification = await verifyTwilioChurchMessagingConfiguration({ config, env: process.env });
  if (!apply) {
    console.log(JSON.stringify({ dryRun: true, projectId, churchId, expectedRevision, verification }, null, 2));
    process.exit(0);
  }
  const saved = await recordChurchMessagingProviderVerification({
    db, churchId, expectedRevision, verification, actor,
  });
  console.log(JSON.stringify({ updated: true, projectId, churchId, revision: saved.revision, configurationVerification: "verified" }, null, 2));
  process.exit(0);
}

if (!Object.keys(changes).length) {
  console.error("Choose --show, --verify, or at least one configuration field to change.");
  process.exit(2);
}
if (!apply) {
  console.log(JSON.stringify({
    dryRun: true,
    projectId,
    churchId,
    expectedRevision,
    changes,
    nextRevision: currentRevision + 1,
    note: "Provider verification is cleared only when the Twilio account, Messaging Service, or sender number changes.",
  }, null, 2));
  process.exit(0);
}
const saved = await updateChurchMessagingConfiguration({ db, churchId, expectedRevision, changes, actor });
console.log(JSON.stringify({ updated: true, projectId, churchId, revision: saved.revision, configRevision: saved.configRevision }, null, 2));
