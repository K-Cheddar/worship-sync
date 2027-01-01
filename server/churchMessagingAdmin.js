import twilio from "twilio";
import {
  churchMessagingConfigurationFingerprint,
  getChurchMessagingConfigurationProblems,
  isChurchMessagingReady,
  normalizeChurchMessagingConfig,
  safeChurchMessagingAuditActor,
} from "./churchMessagingConfig.js";
import { normalizeUsPhoneNumber } from "./phoneNumber.js";
import {
  resolveTwilioAccountConfiguration,
  resolveTwilioStatusCallbackUrl,
  resolveTwilioWebhookAuthTokens,
} from "./smsProvider.js";
import { resolveTwilioInboundCallbackUrl } from "./smsInboundWebhook.js";

const MAX_AUDIT_ROWS = 50;

export const getChurchMessagingStatusProjection = ({
  config: rawConfig,
  churchId,
  automaticSmsAuthorized = false,
  automaticSmsServerGateEnabled = false,
  automaticSmsServerGateReadinessMessage = "",
  serverReadiness = { ready: false, problems: ["SMS server setup has not been checked."] },
} = {}) => {
  const config = normalizeChurchMessagingConfig(rawConfig, churchId);
  const configProblems = getChurchMessagingConfigurationProblems(config, { requireManualEnabled: false });
  const problems = [...configProblems, ...(serverReadiness.ready ? [] : serverReadiness.problems || [])];
  const providerReady = isChurchMessagingReady(config, { requireManualEnabled: false }) && serverReadiness.ready === true;
  const ready = providerReady && config?.manualSmsEnabled === true;
  const setupStatus = !config?.twilioAccountSid && !config?.senderPhoneNumber
    ? "not_configured"
    : configProblems.some((problem) => problem.includes("verification"))
      ? "setup_pending"
      : config?.registrationStatus === "pending"
        ? "registration_pending"
        : config?.registrationStatus === "blocked" || problems.length
          ? "needs_attention"
          : ready && config?.manualSmsEnabled
            ? "ready"
            : !config?.manualSmsEnabled
              ? "disabled"
              : "needs_attention";
  return {
    churchId: config?.churchId || String(churchId || "").trim(),
    setupStatus,
    senderPhoneNumber: config?.senderPhoneNumber || "",
    registrationStatus: config?.registrationStatus || "not_configured",
    configurationVerificationStatus: config?.providerVerification?.status === "verified" && configProblems.every((problem) => !problem.includes("verification"))
      ? "verified"
      : "not_verified",
    providerReady,
    manualSmsEnabled: config?.manualSmsEnabled === true,
    manualSmsAvailable: ready,
    automaticSmsAuthorized: automaticSmsAuthorized === true,
    automaticSmsServerGateEnabled: automaticSmsServerGateEnabled === true,
    automaticSmsAvailable: providerReady && automaticSmsAuthorized === true && automaticSmsServerGateEnabled === true,
    automaticSmsReadinessMessage: !providerReady
      ? "Church messaging setup is not ready."
      : automaticSmsAuthorized !== true
        ? "Automatic SMS has not been authorized for this church."
        : automaticSmsServerGateEnabled !== true
          ? String(automaticSmsServerGateReadinessMessage || "Automatic SMS is disabled on this server.")
          : "",
    revision: config?.revision || 0,
    updatedAt: config?.updatedAt || "",
    problems,
  };
};

export const verifyTwilioChurchMessagingConfiguration = async ({
  config: rawConfig,
  env = process.env,
  clientFactory = twilio,
} = {}) => {
  const config = normalizeChurchMessagingConfig(rawConfig, rawConfig?.churchId);
  if (!config?.twilioAccountSid || !config.senderPhoneNumber ||
      rawConfig?.invalidTwilioAccountSid || rawConfig?.invalidSenderPhoneNumber ||
      rawConfig?.invalidMessagingServiceId) {
    throw new Error("Set a valid Twilio account SID, dedicated sender number, and optional Messaging Service SID first.");
  }
  const { parentAccountSid, targetAccountSid } = resolveTwilioAccountConfiguration({ config, env });
  const parentAuthToken = String(env.TWILIO_AUTH_TOKEN || "").trim();
  if (!parentAccountSid || !parentAuthToken || targetAccountSid !== config.twilioAccountSid) {
    throw new Error("Primary Twilio credentials or the configured target account are not available on this server.");
  }
  const subaccountMessagingAuthTokens = targetAccountSid === parentAccountSid
    ? [parentAuthToken]
    : resolveTwilioWebhookAuthTokens({ accountSid: targetAccountSid, env });
  if (config.messagingServiceId && !subaccountMessagingAuthTokens.length) {
    throw new Error("Credentials for this Twilio Messaging Service account are not configured on this server.");
  }

  let accountClient;
  try {
    accountClient = clientFactory(parentAccountSid, parentAuthToken, {
      ...(targetAccountSid !== parentAccountSid ? { accountSid: targetAccountSid } : {}),
    });
  } catch {
    throw new Error("The Twilio account verification client could not be initialized.");
  }

  let account;
  try {
    account = await accountClient.api.v2010.accounts(targetAccountSid).fetch();
  } catch {
    throw new Error("The configured Twilio account could not be verified.");
  }
  if (String(account.sid || "") !== targetAccountSid || String(account.status || "").toLowerCase() !== "active") {
    throw new Error("The configured Twilio account is unavailable or inactive.");
  }

  let numbers;
  try {
    numbers = await accountClient.api.v2010.accounts(targetAccountSid).incomingPhoneNumbers.list({
      phoneNumber: config.senderPhoneNumber,
      limit: 2,
    });
  } catch {
    throw new Error("The dedicated Twilio sender could not be verified.");
  }
  const matchingNumbers = (Array.isArray(numbers) ? numbers : []).filter((number) =>
    normalizeUsPhoneNumber(number.phoneNumber) === config.senderPhoneNumber);
  if (matchingNumbers.length !== 1 || String(matchingNumbers[0]?.accountSid || "") !== targetAccountSid) {
    throw new Error("The dedicated sending number is not assigned to the configured Twilio account.");
  }

  const inboundCallbackUrl = resolveTwilioInboundCallbackUrl({ env });
  let senderPoolPhoneNumbers = [config.senderPhoneNumber];
  if (config.messagingServiceId) {
    let service;
    let senders;
    // Parent credentials can target child v2010 resources, but the Messaging
    // Services API is hosted on messaging.twilio.com and needs the account's
    // own credentials. Keep the parent-authenticated client for v2010 above.
    for (let tokenIndex = 0; tokenIndex < subaccountMessagingAuthTokens.length; tokenIndex += 1) {
      const authToken = subaccountMessagingAuthTokens[tokenIndex];
      try {
        const messagingClient = targetAccountSid === parentAccountSid
          ? accountClient
          : clientFactory(targetAccountSid, authToken);
        service = await messagingClient.messaging.v1.services(config.messagingServiceId).fetch();
        senders = await messagingClient.messaging.v1.services(config.messagingServiceId).phoneNumbers.list({ limit: 20 });
        break;
      } catch (error) {
        const authenticationRejected = error?.status === 401 || error?.status === 403 || Number(error?.code) === 20003;
        if (authenticationRejected && tokenIndex + 1 < subaccountMessagingAuthTokens.length) continue;
        throw new Error(authenticationRejected
          ? "Twilio rejected the configured credentials for this Messaging Service account."
          : "The configured Twilio Messaging Service could not be verified.");
      }
    }
    if (!service || !Array.isArray(senders)) {
      throw new Error("The configured Twilio Messaging Service could not be verified.");
    }
    if (String(service.sid || "") !== config.messagingServiceId || String(service.accountSid || "") !== targetAccountSid) {
      throw new Error("The Messaging Service does not belong to the configured Twilio account.");
    }
    senderPoolPhoneNumbers = (Array.isArray(senders) ? senders : [])
      .map((sender) => normalizeUsPhoneNumber(sender.phoneNumber))
      .filter(Boolean)
      .sort();
    if (senderPoolPhoneNumbers.length !== 1 || senderPoolPhoneNumbers[0] !== config.senderPhoneNumber) {
      throw new Error("The Messaging Service sender pool must contain only this church's dedicated number.");
    }
    const serviceUsesNumberWebhook = service.useInboundWebhookOnNumber === true;
    const inboundUrl = serviceUsesNumberWebhook ? matchingNumbers[0].smsUrl : service.inboundRequestUrl;
    const inboundMethod = serviceUsesNumberWebhook ? matchingNumbers[0].smsMethod : service.inboundMethod;
    if (String(inboundUrl || "") !== inboundCallbackUrl || String(inboundMethod || "POST").toUpperCase() !== "POST") {
      throw new Error("The Twilio inbound callback must match the configured public WorshipSync URL and use POST.");
    }
  } else if (String(matchingNumbers[0].smsUrl || "") !== inboundCallbackUrl ||
      String(matchingNumbers[0].smsMethod || "POST").toUpperCase() !== "POST") {
    throw new Error("The Twilio inbound callback must match the configured public WorshipSync URL and use POST.");
  }
  // Status callbacks are supplied on each send, so verify that the fixed
  // server callback URL is configured and public before recording readiness.
  resolveTwilioStatusCallbackUrl({ env });
  return {
    status: "verified",
    accountSid: targetAccountSid,
    messagingServiceId: config.messagingServiceId || "",
    senderPhoneNumber: config.senderPhoneNumber,
    senderPoolPhoneNumbers,
    configurationFingerprint: churchMessagingConfigurationFingerprint(config),
    configRevision: config.configRevision,
    inboundCallbackUrl,
    inboundCallbackVerified: true,
    checkedAt: new Date().toISOString(),
  };
};

const configFieldsForAudit = (config) => ({
  twilioAccountSid: config.twilioAccountSid || "",
  messagingServiceId: config.messagingServiceId || "",
  senderPhoneNumber: config.senderPhoneNumber || "",
  registrationStatus: config.registrationStatus || "not_configured",
  manualSmsEnabled: config.manualSmsEnabled === true,
});

export const updateChurchMessagingConfiguration = async ({
  db,
  collectionName = "churchMessagingConfigs",
  churchId: rawChurchId,
  expectedRevision,
  changes = {},
  actor = "firebase-iam-operator",
  now = new Date().toISOString(),
} = {}) => {
  const churchId = String(rawChurchId || "").trim();
  if (!db || !churchId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error("A Firestore database, church ID, and current configuration revision are required.");
  }
  const allowed = new Set([
    "twilioAccountSid", "messagingServiceId", "senderPhoneNumber", "registrationStatus", "manualSmsEnabled",
  ]);
  if (Object.keys(changes).some((field) => !allowed.has(field))) throw new Error("The configuration change includes an unsupported field.");

  const ref = db.collection(collectionName).doc(churchId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const currentRaw = snapshot.exists ? snapshot.data() : null;
    const current = normalizeChurchMessagingConfig(currentRaw, churchId) || {
      churchId, provider: "twilio", registrationStatus: "not_configured", manualSmsEnabled: false,
      revision: 0, configRevision: 0, auditHistory: [],
    };
    if ((current.revision || 0) !== expectedRevision) {
      const error = new Error("Church messaging configuration changed. Reload it and retry with the latest revision.");
      error.code = "messaging_configuration_revision_conflict";
      throw error;
    }
    const nextInput = {
      ...current,
      ...changes,
      churchId,
      provider: "twilio",
      registrationStatus: changes.registrationStatus ?? current.registrationStatus ?? "not_configured",
      manualSmsEnabled: changes.manualSmsEnabled ?? current.manualSmsEnabled ?? false,
    };
    if (!CHURCH_REGISTRATION_STATUS_SET.has(nextInput.registrationStatus)) {
      throw new Error("Registration status must be not_configured, pending, approved, or blocked.");
    }
    const next = normalizeChurchMessagingConfig(nextInput, churchId);
    if (!next) throw new Error("Church messaging configuration is invalid.");
    if (changes.twilioAccountSid !== undefined && !next.twilioAccountSid) throw new Error("Enter a valid Twilio account SID.");
    if (changes.senderPhoneNumber !== undefined && !next.senderPhoneNumber) throw new Error("Enter a valid U.S. sender number.");
    if (changes.messagingServiceId !== undefined && changes.messagingServiceId && !next.messagingServiceId) throw new Error("Enter a valid Twilio Messaging Service SID.");
    if (changes.manualSmsEnabled !== undefined && typeof changes.manualSmsEnabled !== "boolean") throw new Error("Manual SMS availability must be enabled or disabled.");

    const identityChanged = ["twilioAccountSid", "messagingServiceId", "senderPhoneNumber"]
      .some((field) => (next[field] || "") !== (current[field] || ""));
    if (identityChanged) {
      const ownershipQueries = [
        ["senderPhoneNumber", next.senderPhoneNumber],
        ["messagingServiceId", next.messagingServiceId],
      ].filter(([, value]) => value);
      for (const [field, value] of ownershipQueries) {
        const owners = await transaction.get(db.collection(collectionName).where(field, "==", value));
        if (owners.docs.some((doc) => doc.id !== churchId)) {
          throw new Error(field === "senderPhoneNumber"
            ? "That sending number is already assigned to another church."
            : "That Messaging Service is already assigned to another church.");
        }
      }
    }
    const configRevision = (current.configRevision || 0) + (identityChanged ? 1 : 0);
    const saved = {
      ...configFieldsForAudit({ ...next, ...(changes.senderPhoneNumber !== undefined ? { senderPhoneNumber: changes.senderPhoneNumber } : {}) }),
      churchId,
      provider: "twilio",
      ...(next.twilioAccountSid ? { twilioAccountSid: next.twilioAccountSid } : {}),
      ...(next.messagingServiceId ? { messagingServiceId: next.messagingServiceId } : {}),
      ...(next.senderPhoneNumber ? { senderPhoneNumber: next.senderPhoneNumber } : {}),
      registrationStatus: next.registrationStatus,
      manualSmsEnabled: next.manualSmsEnabled,
      revision: (current.revision || 0) + 1,
      configRevision,
      ...(identityChanged ? { providerVerification: null } : next.providerVerification ? { providerVerification: next.providerVerification } : {}),
      createdAt: current.createdAt || now,
      updatedAt: now,
      auditHistory: [
        ...(current.auditHistory || []),
        {
          revision: (current.revision || 0) + 1,
          actor: safeChurchMessagingAuditActor(actor),
          changedFields: Object.keys(changes).sort(),
          at: now,
        },
      ].slice(-MAX_AUDIT_ROWS),
    };
    transaction.set(ref, saved, { merge: false });
    return normalizeChurchMessagingConfig(saved, churchId);
  });
};

const CHURCH_REGISTRATION_STATUS_SET = new Set(["not_configured", "pending", "approved", "blocked"]);

export const recordChurchMessagingProviderVerification = async ({
  db,
  collectionName = "churchMessagingConfigs",
  churchId: rawChurchId,
  expectedRevision,
  verification,
  actor = "firebase-iam-operator",
  now = new Date().toISOString(),
} = {}) => {
  const churchId = String(rawChurchId || "").trim();
  const ref = db.collection(collectionName).doc(churchId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new Error("Church messaging configuration was not found.");
    const current = normalizeChurchMessagingConfig(snapshot.data(), churchId);
    if (!current || current.revision !== expectedRevision ||
        verification?.configurationFingerprint !== churchMessagingConfigurationFingerprint(current) ||
        verification?.configRevision !== current.configRevision) {
      const error = new Error("Church messaging configuration changed during verification. Reload it and verify again.");
      error.code = "messaging_configuration_revision_conflict";
      throw error;
    }
    const saved = {
      ...configFieldsForAudit(current), churchId, provider: "twilio",
      twilioAccountSid: current.twilioAccountSid,
      ...(current.messagingServiceId ? { messagingServiceId: current.messagingServiceId } : {}),
      senderPhoneNumber: current.senderPhoneNumber,
      registrationStatus: current.registrationStatus,
      manualSmsEnabled: current.manualSmsEnabled,
      revision: current.revision + 1,
      configRevision: current.configRevision,
      providerVerification: verification,
      createdAt: current.createdAt,
      updatedAt: now,
      auditHistory: [...current.auditHistory, {
        revision: current.revision + 1,
        actor: safeChurchMessagingAuditActor(actor),
        changedFields: ["providerVerification"],
        at: now,
      }].slice(-MAX_AUDIT_ROWS),
    };
    transaction.set(ref, saved, { merge: false });
    return normalizeChurchMessagingConfig(saved, churchId);
  });
};
