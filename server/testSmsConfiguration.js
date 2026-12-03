import { churchMessagingConfigurationFingerprint } from "./churchMessagingConfig.js";

export const TEST_TWILIO_PARENT_ACCOUNT_SID = `AC${"a".repeat(32)}`;
export const TEST_TWILIO_CHURCH_ACCOUNT_SID = `AC${"b".repeat(32)}`;
export const TEST_TWILIO_MESSAGING_SERVICE_SID = `MG${"c".repeat(32)}`;
export const TEST_TWILIO_CHURCH_AUTH_TOKEN = "test-church-token";
export const TEST_TWILIO_SENDER_PHONE_NUMBER = "+14155550999";
export const TEST_TWILIO_INBOUND_CALLBACK_URL = "https://www.worshipsync.net/api/webhooks/twilio/sms-inbound";
export const TEST_TWILIO_STATUS_CALLBACK_URL = "https://www.worshipsync.net/api/webhooks/twilio/sms-status";

export const configureTwilioTestEnvironment = () => {
  process.env.TWILIO_ACCOUNT_SID = TEST_TWILIO_PARENT_ACCOUNT_SID;
  process.env.TWILIO_AUTH_TOKEN = "test-parent-token";
  process.env.TWILIO_WEBHOOK_AUTH_TOKENS_JSON = JSON.stringify({
    [TEST_TWILIO_CHURCH_ACCOUNT_SID]: TEST_TWILIO_CHURCH_AUTH_TOKEN,
  });
  process.env.TWILIO_INBOUND_CALLBACK_URL = TEST_TWILIO_INBOUND_CALLBACK_URL;
  process.env.TWILIO_STATUS_CALLBACK_URL = TEST_TWILIO_STATUS_CALLBACK_URL;
};

export const createReadyChurchMessagingConfig = ({
  churchId,
  senderPhoneNumber = TEST_TWILIO_SENDER_PHONE_NUMBER,
  accountSid = TEST_TWILIO_CHURCH_ACCOUNT_SID,
  messagingServiceId = TEST_TWILIO_MESSAGING_SERVICE_SID,
  manualSmsEnabled = true,
  registrationStatus = "approved",
} = {}) => {
  const config = {
    churchId,
    provider: "twilio",
    twilioAccountSid: accountSid,
    ...(messagingServiceId ? { messagingServiceId } : {}),
    senderPhoneNumber,
    manualSmsEnabled,
    registrationStatus,
    configRevision: 1,
  };
  config.providerVerification = {
    status: "verified",
    accountSid,
    messagingServiceId: messagingServiceId || "",
    senderPhoneNumber,
    senderPoolPhoneNumbers: [senderPhoneNumber],
    configurationFingerprint: churchMessagingConfigurationFingerprint(config),
    configRevision: config.configRevision,
    inboundCallbackUrl: TEST_TWILIO_INBOUND_CALLBACK_URL,
    inboundCallbackVerified: true,
  };
  return config;
};
