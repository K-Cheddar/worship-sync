import test from "node:test";
import assert from "node:assert/strict";
import {
  getChurchMessagingStatusProjection,
  recordChurchMessagingProviderVerification,
  updateChurchMessagingConfiguration,
  verifyTwilioChurchMessagingConfiguration,
} from "./churchMessagingAdmin.js";
import { normalizeChurchMessagingConfig } from "./churchMessagingConfig.js";
import { getTwilioServerReadiness, resolveTwilioWebhookAuthToken } from "./smsProvider.js";
import { createReadyChurchMessagingConfig } from "./testSmsConfiguration.js";

const parentSid = `AC${"a".repeat(32)}`;
const churchSid = `AC${"b".repeat(32)}`;
const serviceSid = `MG${"c".repeat(32)}`;
const sender = "+14155550999";
const inboundUrl = "https://worshipsync.net/api/webhooks/twilio/sms-inbound";
const statusUrl = "https://worshipsync.net/api/webhooks/twilio/sms-status";
const env = {
  NODE_ENV: "production",
  TWILIO_ACCOUNT_SID: parentSid,
  TWILIO_AUTH_TOKEN: "parent-secret",
  TWILIO_WEBHOOK_AUTH_TOKENS_JSON: JSON.stringify({ [churchSid]: "church-secret" }),
  TWILIO_INBOUND_CALLBACK_URL: inboundUrl,
  TWILIO_STATUS_CALLBACK_URL: statusUrl,
};

const config = (overrides = {}) => ({
  churchId: "church-1",
  provider: "twilio",
  twilioAccountSid: churchSid,
  messagingServiceId: serviceSid,
  senderPhoneNumber: sender,
  registrationStatus: "approved",
  manualSmsEnabled: false,
  revision: 4,
  configRevision: 2,
  ...overrides,
});

const providerClient = ({
  targetAccountSid = churchSid,
  accountStatus = "active",
  numberAccountSid = targetAccountSid,
  serviceAccountSid = targetAccountSid,
  pool = [sender],
  serviceUrl = inboundUrl,
  acceptedServiceTokens = targetAccountSid === parentSid ? ["parent-secret"] : ["church-secret"],
} = {}) => {
  const factoryCalls = [];
  const clientFactory = (credentialAccountSid, authToken, options) => {
    factoryCalls.push({ credentialAccountSid, authToken, options });
    const parentV2010Auth = credentialAccountSid === parentSid && authToken === "parent-secret" &&
      (targetAccountSid === parentSid ? !options?.accountSid : options?.accountSid === targetAccountSid);
    const serviceAuth = credentialAccountSid === targetAccountSid && acceptedServiceTokens.includes(authToken);
    const unauthorized = async () => {
      throw Object.assign(new Error("Twilio rejected test credentials"), { status: 401, code: 20003 });
    };
    const serviceRequest = (callback) => serviceAuth ? callback() : unauthorized();
    return {
      api: { v2010: { accounts: (accountSid) => ({
        fetch: async () => parentV2010Auth ? { sid: accountSid, status: accountStatus } : unauthorized(),
        incomingPhoneNumbers: { list: async () => parentV2010Auth
          ? [{ phoneNumber: sender, accountSid: numberAccountSid, smsUrl: inboundUrl, smsMethod: "POST" }]
          : unauthorized() },
      }) } },
      messaging: { v1: { services: (sid) => ({
        fetch: async () => serviceRequest(() => ({ sid, accountSid: serviceAccountSid, inboundRequestUrl: serviceUrl, inboundMethod: "POST" })),
        phoneNumbers: { list: async () => serviceRequest(() => pool.map((phoneNumber) => ({ phoneNumber }))) },
      }) } },
    };
  };
  return { clientFactory, factoryCalls };
};

const fakeDb = (seed = {}) => {
  const docs = new Map(Object.entries(seed));
  const makeRef = (collection, id) => ({ collection, id });
  const collection = (name) => ({
    doc: (id) => makeRef(name, id),
    where: (field, operator, value) => ({ collection: name, field, operator, value }),
  });
  return {
    docs,
    collection,
    async runTransaction(callback) {
      return callback({
        async get(ref) {
          if (ref.field) {
            const matches = [...docs.entries()]
              .filter(([key, value]) => key.startsWith(`${ref.collection}:`) && value?.[ref.field] === ref.value)
              .map(([key, value]) => ({ id: key.slice(ref.collection.length + 1), data: () => value }));
            return { docs: matches };
          }
          const value = docs.get(`${ref.collection}:${ref.id}`);
          return { exists: Boolean(value), data: () => value };
        },
        set(ref, value) { docs.set(`${ref.collection}:${ref.id}`, value); },
      });
    },
  };
};

test("verification checks account, dedicated number, single-sender service pool and inbound callback read-only", async () => {
  const raw = config();
  const provider = providerClient();
  const verification = await verifyTwilioChurchMessagingConfiguration({ config: raw, env, clientFactory: provider.clientFactory });
  assert.equal(verification.status, "verified");
  assert.equal(verification.accountSid, churchSid);
  assert.equal(verification.senderPhoneNumber, sender);
  assert.deepEqual(verification.senderPoolPhoneNumbers, [sender]);
  assert.equal(verification.inboundCallbackUrl, inboundUrl);
  assert.equal(verification.inboundCallbackVerified, true);
  assert.doesNotMatch(JSON.stringify(verification), /secret|authToken/i);
  assert.deepEqual(provider.factoryCalls, [
    { credentialAccountSid: parentSid, authToken: "parent-secret", options: { accountSid: churchSid } },
    { credentialAccountSid: churchSid, authToken: "church-secret", options: undefined },
  ]);
});

test("parent-account configuration verification uses parent credentials for both Twilio APIs", async () => {
  const parentConfig = config({ twilioAccountSid: parentSid });
  const provider = providerClient({ targetAccountSid: parentSid, serviceAccountSid: parentSid });
  const verification = await verifyTwilioChurchMessagingConfiguration({
    config: parentConfig,
    env: { ...env, TWILIO_WEBHOOK_AUTH_TOKENS_JSON: "{}" },
    clientFactory: provider.clientFactory,
  });
  assert.equal(verification.accountSid, parentSid);
  assert.deepEqual(provider.factoryCalls, [
    { credentialAccountSid: parentSid, authToken: "parent-secret", options: {} },
  ]);
});

test("subaccount Messaging Service verification rejects missing and incorrect account credentials", async () => {
  const missingCredentials = providerClient();
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(),
    env: { ...env, TWILIO_WEBHOOK_AUTH_TOKENS_JSON: "{}" },
    clientFactory: missingCredentials.clientFactory,
  }), /credentials for this Twilio Messaging Service account are not configured/i);
  assert.deepEqual(missingCredentials.factoryCalls, [], "missing subaccount credentials fail before any Twilio request");

  const wrongCredentials = providerClient({ acceptedServiceTokens: ["valid-church-token"] });
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(),
    env: { ...env, TWILIO_WEBHOOK_AUTH_TOKENS_JSON: JSON.stringify({ [churchSid]: "wrong-church-token" }) },
    clientFactory: wrongCredentials.clientFactory,
  }), (error) => {
    assert.match(error.message, /rejected the configured credentials/i);
    assert.doesNotMatch(error.message, /wrong-church-token|parent-secret/);
    return true;
  });
  assert.deepEqual(wrongCredentials.factoryCalls.map(({ credentialAccountSid, authToken }) => [credentialAccountSid, authToken]), [
    [parentSid, "parent-secret"], [churchSid, "wrong-church-token"],
  ]);
});

test("Messaging Service verification preserves same-account token rotation fallback", async () => {
  const provider = providerClient({ acceptedServiceTokens: ["new-church-token"] });
  const rotationEnv = {
    ...env,
    TWILIO_WEBHOOK_AUTH_TOKENS_JSON: JSON.stringify({ [churchSid]: ["old-church-token", "new-church-token"] }),
  };
  const verification = await verifyTwilioChurchMessagingConfiguration({
    config: config(), env: rotationEnv, clientFactory: provider.clientFactory,
  });
  assert.equal(verification.status, "verified");
  assert.deepEqual(provider.factoryCalls.map(({ credentialAccountSid, authToken }) => [credentialAccountSid, authToken]), [
    [parentSid, "parent-secret"], [churchSid, "old-church-token"], [churchSid, "new-church-token"],
  ]);
});

test("verification rejects foreign accounts, extra senders, and changed inbound callbacks", async () => {
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(), env, clientFactory: providerClient({ serviceAccountSid: parentSid }).clientFactory,
  }), /does not belong/i);
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(), env, clientFactory: providerClient({ pool: [sender, "+14155550888"] }).clientFactory,
  }), /sender pool must contain only/i);
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(), env, clientFactory: providerClient({ numberAccountSid: parentSid }).clientFactory,
  }), /not assigned to the configured Twilio account/i);
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(), env, clientFactory: providerClient({ numberAccountSid: "" }).clientFactory,
  }), /not assigned to the configured Twilio account/i);
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(), env, clientFactory: providerClient({ serviceUrl: "https://attacker.test/inbound" }).clientFactory,
  }), /inbound callback must match/i);
  await assert.rejects(verifyTwilioChurchMessagingConfiguration({
    config: config(), env: { ...env, TWILIO_INBOUND_CALLBACK_URL: "http://localhost/inbound" }, clientFactory: providerClient().clientFactory,
  }), /public HTTPS URL/i);
});

test("configuration writes are revision checked, exclusive and invalidate verification on identity changes", async () => {
  const initial = { ...config(), providerVerification: { status: "verified" }, createdAt: "created" };
  const db = fakeDb({ "churchMessagingConfigs:church-1": initial });
  await assert.rejects(updateChurchMessagingConfiguration({
    db, churchId: "church-1", expectedRevision: 3, changes: { registrationStatus: "pending" },
  }), (error) => error.code === "messaging_configuration_revision_conflict");

  const saved = await updateChurchMessagingConfiguration({
    db, churchId: "church-1", expectedRevision: 4,
    changes: { senderPhoneNumber: "+14155550111", manualSmsEnabled: true },
    actor: `serviceAccountToken_${"A".repeat(40)}`, now: "2026-12-03T12:00:00.000Z",
  });
  assert.equal(saved.revision, 5);
  assert.equal(saved.configRevision, 3);
  assert.equal(saved.providerVerification, null);
  assert.equal(saved.manualSmsEnabled, true);
  assert.deepEqual(saved.auditHistory.at(-1).changedFields, ["manualSmsEnabled", "senderPhoneNumber"]);
  assert.equal("authToken" in saved, false);
  assert.equal(db.docs.get("churchMessagingConfigs:church-1").auditHistory.at(-1).actor, "firebase-iam-operator");

  const duplicateDb = fakeDb({
    "churchMessagingConfigs:church-1": config(),
    "churchMessagingConfigs:church-2": { ...config({ churchId: "church-2" }), senderPhoneNumber: "+14155550111" },
  });
  await assert.rejects(updateChurchMessagingConfiguration({
    db: duplicateDb, churchId: "church-1", expectedRevision: 4,
    changes: { senderPhoneNumber: "+14155550111" },
  }), /already assigned to another church/i);
});

test("verification writes only when the checked revision and identity still match", async () => {
  const original = config();
  const verification = await verifyTwilioChurchMessagingConfiguration({ config: original, env, clientFactory: providerClient().clientFactory });
  const db = fakeDb({ "churchMessagingConfigs:church-1": original });
  const saved = await recordChurchMessagingProviderVerification({
    db, churchId: "church-1", expectedRevision: 4, verification, actor: "operator@example.test",
  });
  assert.equal(saved.revision, 5);
  assert.equal(saved.configRevision, 2);
  assert.equal(saved.providerVerification.configurationFingerprint, verification.configurationFingerprint);
  assert.equal(saved.manualSmsEnabled, false);
  await assert.rejects(recordChurchMessagingProviderVerification({
    db, churchId: "church-1", expectedRevision: 4, verification,
  }), (error) => error.code === "messaging_configuration_revision_conflict");
});

test("church status is secret-free and keeps manual and automatic gates separate", () => {
  const raw = {
    ...config(),
    providerVerification: {
      status: "verified", accountSid: churchSid, messagingServiceId: serviceSid,
      senderPhoneNumber: sender, senderPoolPhoneNumbers: [sender],
      configurationFingerprint: "0".repeat(64), configRevision: 2,
      inboundCallbackUrl: inboundUrl, inboundCallbackVerified: true,
      authToken: "must-not-escape",
    },
    authToken: "must-not-escape",
  };
  const status = getChurchMessagingStatusProjection({
    config: raw, churchId: "church-1", automaticSmsAuthorized: true,
    serverReadiness: { ready: true, problems: [] },
  });
  assert.equal(status.manualSmsEnabled, false);
  assert.equal(status.manualSmsAvailable, false);
  assert.equal(status.automaticSmsAuthorized, true);
  assert.equal(status.automaticSmsAvailable, false);
  assert.equal(status.providerReady, false);
  assert.doesNotMatch(JSON.stringify(status), /AC[a-f0-9]{32}|MG[a-f0-9]{32}|must-not-escape|authToken/i);
});

test("account-specific webhook token readiness requires the configured account mapping", () => {
  assert.equal(resolveTwilioWebhookAuthToken({ accountSid: churchSid, env }), "church-secret");
  const readyConfig = createReadyChurchMessagingConfig({ churchId: "church-1" });
  assert.equal(getTwilioServerReadiness({ config: readyConfig, env }).ready, true);
  assert.equal(getTwilioServerReadiness({ config: {
    ...readyConfig,
    twilioAccountSid: `AC${"d".repeat(32)}`,
  }, env }).ready, false);
});

test("normalization excludes provider secrets from the church config model", () => {
  const normalized = normalizeChurchMessagingConfig({
    ...config(), authToken: "secret",
    auditHistory: [{ revision: 9, actor: `serviceAccountToken_${"A".repeat(40)}`, changedFields: ["authToken"], token: "secret" }],
  }, "church-1");
  assert.equal(normalized.authToken, undefined);
  assert.equal(normalized.auditHistory[0].actor, "firebase-iam-operator");
  assert.deepEqual(normalized.auditHistory[0].changedFields, []);
  assert.doesNotMatch(JSON.stringify(normalized), /secret|authToken/i);
});
