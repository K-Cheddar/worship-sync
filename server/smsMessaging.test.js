import test from "node:test";
import assert from "node:assert/strict";
import twilio from "twilio";
import {
  canSmsMember,
  resolveSmsMemberEligibility,
} from "./smsEligibility.js";
import {
  churchMessagingConfigurationFingerprint,
  isChurchMessagingReady,
  normalizeChurchMessagingConfig,
} from "./churchMessagingConfig.js";
import { buildTeamIntakeSms, measureSmsMessage } from "./smsMessage.js";
import {
  createFakeSmsProvider,
  createSmsProviderForConfig,
  createTwilioSmsProvider,
  getTwilioServerReadiness,
  SMS_PROVIDER_REQUEST_TIMEOUT_MS,
  normalizeTwilioStatus,
  resolveTwilioAccountConfiguration,
  resolveTwilioStatusCallbackUrl,
  resolveTwilioWebhookAuthToken,
  resolveTwilioWebhookAuthTokens,
  validateTwilioWebhookSignatureForConfiguredTokens,
  validateTwilioWebhookSignature,
} from "./smsProvider.js";
import {
  nextSmsDeliveryStatus,
  normalizeSmsDeliveryStatus,
} from "./smsDeliveryAttempts.js";

const member = (phoneNumber) => ({ memberId: "member_1", phoneNumber });

const verifiedConfig = (overrides = {}) => {
  const value = {
    churchId: "church_1",
    provider: "twilio",
    twilioAccountSid: `AC${"a".repeat(32)}`,
    messagingServiceId: `MG${"b".repeat(32)}`,
    senderPhoneNumber: "+19545551234",
    registrationStatus: "approved",
    manualSmsEnabled: true,
    revision: 2,
    configRevision: 1,
    ...overrides,
  };
  value.providerVerification = {
    status: "verified",
    accountSid: value.twilioAccountSid,
    messagingServiceId: value.messagingServiceId,
    senderPhoneNumber: value.senderPhoneNumber,
    senderPoolPhoneNumbers: [value.senderPhoneNumber],
    configurationFingerprint: churchMessagingConfigurationFingerprint(value),
    configRevision: value.configRevision,
    inboundCallbackUrl: "https://worshipsync.net/api/webhooks/twilio/sms-inbound",
    inboundCallbackVerified: true,
  };
  return value;
};
test("safe development mode refuses to construct the external SMS provider", () => {
  assert.throws(
    () => createSmsProviderForConfig({
      config: { twilioAccountSid: "ACsynthetic" },
      env: { WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY: "true" },
    }),
    { code: "external_delivery_disabled", statusCode: 503 },
  );
});

test("SMS eligibility requires a church-scoped opted-in consent", () => {
  assert.equal(
    canSmsMember({
      member: member("(954) 555-1234"),
      churchId: "church_1",
      consent: null,
    }),
    false,
  );
  assert.deepEqual(
    resolveSmsMemberEligibility({
      member: member("(954) 555-1234"),
      churchId: "church_1",
      consent: {
        churchId: "church_1",
        status: "pending",
        verificationCodeHash: "pending-challenge",
      },
    }),
    { status: "consent_needed", eligible: false, phoneNumber: "+19545551234" },
  );
  assert.deepEqual(
    resolveSmsMemberEligibility({
      member: member("(954) 555-1234"),
      churchId: "church_1",
      consent: { churchId: "church_1", status: "opted_in" },
    }),
    { status: "enabled", eligible: true, phoneNumber: "+19545551234" },
  );
});

test("phone-level opt-out wins for every shared-number member in one church", () => {
  const consent = {
    churchId: "church_1",
    status: "opted_out",
    optedOutAt: "2026-09-23T00:00:00.000Z",
  };
  const first = resolveSmsMemberEligibility({
    member: member("+19545551234"),
    churchId: "church_1",
    consent,
  });
  const second = resolveSmsMemberEligibility({
    member: { memberId: "member_2", phoneNumber: "(954) 555-1234" },
    churchId: "church_1",
    consent,
  });
  assert.equal(first.status, "opted_out");
  assert.equal(second.status, "opted_out");
  assert.equal(first.memberId, undefined);
  assert.equal(second.memberId, undefined);
});

test("identical shared numbers remain independent between churches", () => {
  const memberRecord = member("+19545551234");
  assert.equal(
    resolveSmsMemberEligibility({
      member: memberRecord,
      churchId: "church_a",
      consent: { churchId: "church_a", status: "opted_in" },
    }).status,
    "enabled",
  );
  assert.equal(
    resolveSmsMemberEligibility({
      member: memberRecord,
      churchId: "church_b",
      consent: { churchId: "church_a", status: "opted_in" },
    }).status,
    "consent_needed",
  );
});

test("invalid and missing member phone numbers are not eligible", () => {
  assert.equal(
    resolveSmsMemberEligibility({
      member: member(""),
      churchId: "church_1",
      consent: { status: "opted_in" },
    }).status,
    "no_mobile",
  );
  assert.equal(
    resolveSmsMemberEligibility({
      member: member("+11235551234"),
      churchId: "church_1",
      consent: { status: "opted_in" },
    }).status,
    "no_mobile",
  );
});

test("church messaging config requires current account, sender, callback, and approved registration verification", () => {
  const config = normalizeChurchMessagingConfig({ ...verifiedConfig(), authToken: "must-not-survive-normalization" });
  assert.equal(isChurchMessagingReady(config), true);
  assert.equal(config.authToken, undefined);
  assert.equal(config.twilioAccountSid, verifiedConfig().twilioAccountSid);
  assert.equal(
    isChurchMessagingReady({ ...config, registrationStatus: "pending" }),
    false,
  );
  assert.equal(isChurchMessagingReady({ ...config, senderPhoneNumber: "+19545550000" }), false);
  assert.equal(isChurchMessagingReady({ ...config, providerVerification: null }), false);
  assert.equal(isChurchMessagingReady(normalizeChurchMessagingConfig({
    ...verifiedConfig(), senderPhoneNumber: "not-a-phone",
  })), false);
});

test("centralized intake SMS contains a personalized URL and exposes segment length", () => {
  const message = buildTeamIntakeSms({
    churchName: "Grace Church",
    formName: "October availability",
    publicUrl: "https://www.worshipsync.net/a/r_123456789012345678901234",
    collectsAvailability: true,
  });
  assert.equal(
    message.body,
    "Grace Church: Please submit your October availability: https://www.worshipsync.net/a/r_123456789012345678901234 Reply STOP to opt out.",
  );
  assert.doesNotMatch(message.body, /member_1|19545551234/);
  assert.equal(message.segmentCount, 1);
});

test("availability reminders keep the concise form name and fit one typical GSM-7 segment", () => {
  const message = buildTeamIntakeSms({
    churchName: "Grace Church",
    formName: "October availability",
    publicUrl: "https://www.worshipsync.net/a/r_123456789012345678901234",
    intentType: "availability_reminder",
    collectsAvailability: true,
  });
  assert.equal(
    message.body,
    "Grace Church: Reminder: Please submit your October availability: https://www.worshipsync.net/a/r_123456789012345678901234 Reply STOP to opt out.",
  );
  assert.equal(message.encoding, "gsm7");
  assert.equal(message.segmentCount, 1);
});

test("SMS measurement counts GSM-7 extension characters as two septets", () => {
  assert.deepEqual(measureSmsMessage("A^B\\C\u20acD"), {
    encoding: "gsm7",
    characterCount: 7,
    unitCount: 10,
    segmentCount: 1,
  });
  assert.equal(measureSmsMessage("A".repeat(160)).segmentCount, 1);
  assert.equal(measureSmsMessage("A".repeat(161)).segmentCount, 2);
  assert.equal(measureSmsMessage("A".repeat(153)).segmentCount, 1);
  assert.equal(measureSmsMessage("A".repeat(154)).segmentCount, 1);
  assert.equal(measureSmsMessage("^".repeat(80)).segmentCount, 1);
  assert.equal(measureSmsMessage("^".repeat(81)).segmentCount, 2);
});

test("SMS measurement uses UCS-2 units and concatenated limits for Unicode", () => {
  assert.deepEqual(measureSmsMessage("\u{1f642}"), {
    encoding: "ucs2",
    characterCount: 1,
    unitCount: 2,
    segmentCount: 1,
  });
  assert.equal(measureSmsMessage("\u{1f642}".repeat(70)).segmentCount, 3);
  assert.equal(measureSmsMessage("\u{1f642}".repeat(35)).segmentCount, 1);
  assert.equal(measureSmsMessage("\u{1f642}".repeat(36)).segmentCount, 2);
});

test("fake provider is deterministic and Twilio responses normalize inside the provider boundary", async () => {
  const fake = createFakeSmsProvider();
  const result = await fake.sendMessage({ to: "+19545551234", body: "hello" });
  assert.equal(result.status, "accepted");
  assert.equal(fake.calls.length, 1);
  assert.equal(normalizeTwilioStatus("queued"), "accepted");
  assert.equal(normalizeTwilioStatus("delivered"), "delivered");

  const created = [];
  let factoryArgs;
  const provider = createTwilioSmsProvider({
    accountSid: "AC_subaccount",
    parentAccountSid: "AC_parent",
    authToken: "token",
    messagingServiceId: "MG123",
    senderPhoneNumber: "+19545551234",
    clientFactory: (...args) => {
      factoryArgs = args;
      return {
        messages: {
          create: async (input) => {
            created.push(input);
            return { sid: "SM123", status: "queued" };
          },
        },
      };
    },
  });
  assert.deepEqual(
    await provider.sendMessage({ to: "+19545551234", body: "hello" }),
    { providerMessageId: "SM123", status: "accepted" },
  );
  assert.equal(created[0].messagingServiceSid, "MG123");
  assert.equal(created[0].from, "+19545551234");
  assert.deepEqual(factoryArgs, [
    "AC_parent",
    "token",
    { accountSid: "AC_subaccount", timeout: SMS_PROVIDER_REQUEST_TIMEOUT_MS },
  ]);
  assert.equal(SMS_PROVIDER_REQUEST_TIMEOUT_MS, 15_000);
  assert.deepEqual(
    resolveTwilioAccountConfiguration({
      config: { twilioAccountSid: "AC_subaccount" },
      env: { TWILIO_ACCOUNT_SID: "AC_parent" },
    }),
    { parentAccountSid: "AC_parent", targetAccountSid: "AC_subaccount" },
  );
});

test("production callback URL is explicit and proxy request data cannot change it", async () => {
  const env = {
    NODE_ENV: "production",
    TWILIO_STATUS_CALLBACK_URL: "https://status.worshipsync.com/twilio/status",
  };
  assert.equal(
    resolveTwilioStatusCallbackUrl({
      env,
      request: {
        protocol: "http",
        originalUrl: "/api/webhooks/twilio/sms-status",
        get: () => "internal.herokuapp.com",
      },
    }),
    env.TWILIO_STATUS_CALLBACK_URL,
  );
  assert.throws(
    () => resolveTwilioStatusCallbackUrl({ env: { NODE_ENV: "production" } }),
    /TWILIO_STATUS_CALLBACK_URL must be set in production/,
  );
  assert.throws(
    () => resolveTwilioStatusCallbackUrl({
      env: { NODE_ENV: "production", TWILIO_STATUS_CALLBACK_URL: "http://localhost:5000/status" },
    }),
    /must be a valid public HTTPS URL in production/,
  );
  let created;
  const provider = createTwilioSmsProvider({
    accountSid: "AC123", authToken: "token", senderPhoneNumber: "+19545551234",
    clientFactory: () => ({ messages: { create: async (input) => {
      created = input;
      return { sid: "SM123", status: "queued" };
    } } }),
  });
  await provider.sendMessage({
    to: "+19545550123",
    body: "hello",
    statusCallbackUrl: resolveTwilioStatusCallbackUrl({ env }),
  });
  assert.equal(created.statusCallback, env.TWILIO_STATUS_CALLBACK_URL);
});

test("development omits an unconfigured callback and accepts an explicit public tunnel", () => {
  assert.equal(resolveTwilioStatusCallbackUrl({ env: { NODE_ENV: "development" } }), undefined);
  assert.equal(
    resolveTwilioStatusCallbackUrl({
      env: { NODE_ENV: "development", TWILIO_STATUS_CALLBACK_URL: "https://worshipsync.ngrok-free.app/status" },
    }),
    "https://worshipsync.ngrok-free.app/status",
  );
});

test("development private callback values are omitted from Twilio sends", async () => {
  const created = [];
  const provider = createTwilioSmsProvider({
    accountSid: "AC123", authToken: "token", senderPhoneNumber: "+19545551234",
    clientFactory: () => ({ messages: { create: async (input) => {
      created.push(input);
      return { sid: "SM123", status: "queued" };
    } } }),
  });
  for (const callback of [
    "http://localhost:5000/api/webhooks/twilio/sms-status",
    "https://127.0.0.1/status",
    "https://192.168.1.20/status",
    "https://worshipsync.local/status",
  ]) {
    const statusCallbackUrl = resolveTwilioStatusCallbackUrl({
      env: { NODE_ENV: "development", TWILIO_STATUS_CALLBACK_URL: callback },
    });
    await provider.sendMessage({ to: "+19545550123", body: "hello", statusCallbackUrl });
  }
  assert.equal(created.length, 4);
  assert.ok(created.every((input) => !("statusCallback" in input)));
});

test("an explicit public development callback is sent to Twilio", async () => {
  let created;
  const provider = createTwilioSmsProvider({
    accountSid: "AC123", authToken: "token", senderPhoneNumber: "+19545551234",
    clientFactory: () => ({ messages: { create: async (input) => {
      created = input;
      return { sid: "SM123", status: "queued" };
    } } }),
  });
  const statusCallbackUrl = resolveTwilioStatusCallbackUrl({
    env: { NODE_ENV: "development", TWILIO_STATUS_CALLBACK_URL: "https://worshipsync.ngrok-free.app/status" },
  });
  await provider.sendMessage({ to: "+19545550123", body: "hello", statusCallbackUrl });
  assert.equal(created.statusCallback, statusCallbackUrl);
});

test("Twilio webhook validation accepts the signed callback and rejects mutations", () => {
  const authToken = "test-auth-token";
  const url = "https://example.test/api/webhooks/twilio/sms-status";
  const params = { MessageSid: "SM123", MessageStatus: "delivered" };
  const signature = twilio.getExpectedTwilioSignature(authToken, url, params);

  assert.equal(
    validateTwilioWebhookSignature({ authToken, signature, url, params }),
    true,
  );
  assert.equal(
    validateTwilioWebhookSignature({
      authToken,
      signature,
      url,
      params: { ...params, MessageStatus: "failed" },
    }),
    false,
  );
});

test("delivery status progression is monotonic and preserves final states", () => {
  assert.equal(normalizeSmsDeliveryStatus("unknown"), "accepted");
  assert.equal(nextSmsDeliveryStatus("delivered", "sent"), "delivered");
  assert.equal(nextSmsDeliveryStatus("failed", "queued"), "failed");
  assert.equal(nextSmsDeliveryStatus("sent", "delivered"), "delivered");
});


test("Twilio adapter requires explicit REST rejection evidence, not a code alone", async () => {
  for (const [fields, expected, expectedRetryable] of [
    [{ status: 400, code: 21609 }, true, false], [{ status: 429, code: 20429 }, true, true],
    [{ status: 408, code: 21609 }, false, false], [{ status: 503, code: 21609 }, false, false],
    [{ code: 21609 }, false, false], [{ statusCode: 400, code: 21609 }, false, false],
  ]) {
    const provider = createTwilioSmsProvider({ accountSid: "AC1", authToken: "test", senderPhoneNumber: "+14155550123",
      clientFactory: () => ({ messages: { create: async () => { throw Object.assign(new Error("fake rejection"), fields); } } }),
    });
    await assert.rejects(provider.sendMessage({ to: "+14155550124", body: "test" }), (error) =>
      error.definitiveRejection === expected && error.retryable === expectedRetryable);
  }
});

test("Twilio target accounts and webhook signing tokens are explicitly account scoped", () => {
  const parentSid = `AC${"a".repeat(32)}`;
  const churchSid = `AC${"b".repeat(32)}`;
  const env = {
    NODE_ENV: "production",
    TWILIO_ACCOUNT_SID: parentSid,
    TWILIO_AUTH_TOKEN: "parent-auth-token",
    TWILIO_WEBHOOK_AUTH_TOKENS_JSON: JSON.stringify({ [churchSid]: "church-auth-token" }),
    TWILIO_INBOUND_CALLBACK_URL: "https://worshipsync.net/api/webhooks/twilio/sms-inbound",
    TWILIO_STATUS_CALLBACK_URL: "https://worshipsync.net/api/webhooks/twilio/sms-status",
  };
  assert.equal(resolveTwilioWebhookAuthToken({ accountSid: churchSid, env }), "church-auth-token");
  assert.equal(resolveTwilioWebhookAuthToken({ accountSid: parentSid, env }), "parent-auth-token");
  assert.equal(resolveTwilioWebhookAuthToken({ accountSid: `AC${"c".repeat(32)}`, env }), "");
  assert.equal(getTwilioServerReadiness({ config: verifiedConfig({ twilioAccountSid: churchSid }), env }).ready, true);
  assert.throws(() => createSmsProviderForConfig({
    config: { provider: "twilio", senderPhoneNumber: "+19545551234" },
    env: { ...env, TWILIO_MESSAGING_SERVICE_SID: `MG${"d".repeat(32)}`, TWILIO_FROM_NUMBER: "+19545551234" },
  }), /church-specific SMS sending configuration is incomplete/i);
  assert.throws(() => createSmsProviderForConfig({
    config: { provider: "twilio", twilioAccountSid: churchSid },
    env: { ...env, TWILIO_FROM_NUMBER: "+19545551234" },
  }), /church-specific SMS sending configuration is incomplete/i);
});

test("webhook token rotation is scoped to one known account and rejects ambiguous signatures", () => {
  const accountSid = `AC${"b".repeat(32)}`;
  const env = {
    TWILIO_ACCOUNT_SID: `AC${"a".repeat(32)}`,
    TWILIO_AUTH_TOKEN: "primary-account-token",
    TWILIO_WEBHOOK_AUTH_TOKENS_JSON: JSON.stringify({
      [accountSid]: ["current-account-token", "secondary-account-token"],
    }),
  };
  assert.deepEqual(resolveTwilioWebhookAuthTokens({ accountSid, env }), [
    "current-account-token", "secondary-account-token",
  ]);
  assert.deepEqual(resolveTwilioWebhookAuthTokens({ accountSid: env.TWILIO_ACCOUNT_SID, env }), [
    "primary-account-token",
  ]);
  assert.deepEqual(resolveTwilioWebhookAuthTokens({ accountSid: `AC${"c".repeat(32)}`, env }), []);
  assert.equal(validateTwilioWebhookSignatureForConfiguredTokens({
    authTokens: ["old", "new"], signature: "signature", url: "https://example.test/hook", params: {},
    validateSignature: ({ authToken }) => authToken === "new",
  }), true);
  assert.equal(validateTwilioWebhookSignatureForConfiguredTokens({
    authTokens: ["old", "new"], signature: "signature", url: "https://example.test/hook", params: {},
    validateSignature: () => true,
  }), false);
});
