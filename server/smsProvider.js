import twilio from "twilio";
import { isIP } from "node:net";
import { normalizeSmsDeliveryStatus } from "./smsDeliveryAttempts.js";

export const TWILIO_STATUS_CALLBACK_PATH = "/api/webhooks/twilio/sms-status";
export const SMS_PROVIDER_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Production must use one configured public URL for both Twilio sends and
 * signature validation. Local development omits callbacks unless a public
 * tunnel URL is explicitly configured.
 */
const isNonPublicIpv4 = (hostname) => {
  if (isIP(hostname) !== 4) return false;
  const octets = hostname.split(".").map(Number);
  const [first, second] = octets;
  return first === 0 || first === 10 || first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && (second === 0 || second === 168)) ||
    (first === 198 && (second === 18 || second === 19 || second === 51)) ||
    (first === 203 && second === 0) || first >= 224;
};

const isNonPublicIpv6 = (hostname) => {
  const normalized = hostname.toLowerCase();
  if (normalized === "::" || normalized === "::1" ||
      normalized.startsWith("fc") || normalized.startsWith("fd") ||
      normalized.startsWith("fe8") || normalized.startsWith("fe9") ||
      normalized.startsWith("fea") || normalized.startsWith("feb") ||
      normalized.startsWith("ff") || normalized.startsWith("2001:db8:")) return true;
  const mappedIpv4 = normalized.match(/^(?:::ffff:)(\d+\.\d+\.\d+\.\d+)$/);
  return Boolean(mappedIpv4 && isNonPublicIpv4(mappedIpv4[1]));
};

export const isPublicTwilioCallbackUrl = (value) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname || !hostname.includes(".")) return false;
  if (isIP(hostname) === 4) return !isNonPublicIpv4(hostname);
  if (isIP(hostname) === 6) return !isNonPublicIpv6(hostname);
  return !/(?:^|\.)(?:localhost|local|internal|test|example|invalid|onion|home\.arpa)$/.test(hostname);
};

export const resolveTwilioStatusCallbackUrl = ({
  env = process.env,
} = {}) => {
  const configured = String(env.TWILIO_STATUS_CALLBACK_URL || "").trim();
  const production = env.NODE_ENV === "production";
  if (configured && isPublicTwilioCallbackUrl(configured)) return configured;
  if (production) {
    const error = new Error(configured
      ? "TWILIO_STATUS_CALLBACK_URL must be a valid public HTTPS URL in production."
      : "TWILIO_STATUS_CALLBACK_URL must be set in production.");
    error.statusCode = 503;
    throw error;
  }
  return undefined;
};

const TWILIO_STATUS_MAP = new Map([
  ["queued", "accepted"],
  ["accepted", "accepted"],
  ["sending", "accepted"],
  ["sent", "sent"],
  ["delivered", "delivered"],
  ["undelivered", "undelivered"],
  ["failed", "failed"],
  ["canceled", "failed"],
]);

export const normalizeTwilioStatus = (value) =>
  TWILIO_STATUS_MAP.get(String(value || "").trim().toLowerCase()) || "";

export const validateTwilioWebhookSignature = ({
  authToken,
  signature,
  url,
  params,
}) =>
  Boolean(
    authToken &&
      signature &&
      url &&
      twilio.validateRequest(authToken, signature, url, params || {}),
  );

export const createTwilioSmsProvider = ({
  accountSid,
  parentAccountSid,
  authToken,
  messagingServiceId,
  senderPhoneNumber,
  clientFactory = twilio,
} = {}) => {
  const normalizedAccountSid = String(accountSid || "").trim();
  const normalizedParentAccountSid = String(
    parentAccountSid || accountSid || "",
  ).trim();
  const normalizedAuthToken = String(authToken || "").trim();
  const normalizedMessagingServiceId = String(messagingServiceId || "").trim();
  const normalizedSenderPhoneNumber = String(senderPhoneNumber || "").trim();
  if (
    !normalizedAccountSid ||
    !normalizedParentAccountSid ||
    !normalizedAuthToken ||
    !normalizedSenderPhoneNumber
  ) {
    const error = new Error("SMS messaging is not configured on this server.");
    error.statusCode = 503;
    error.code = "sms_provider_not_configured";
    throw error;
  }

  // Twilio's SDK accepts parent SID + parent token plus the target subaccount
  // SID as `{ accountSid }`. This keeps subaccount targeting at the provider
  // boundary; church/domain code never needs to know credential mechanics.
  const client = clientFactory(normalizedParentAccountSid, normalizedAuthToken, {
    ...(normalizedAccountSid !== normalizedParentAccountSid
      ? { accountSid: normalizedAccountSid }
      : {}),
    timeout: SMS_PROVIDER_REQUEST_TIMEOUT_MS,
  });
  return {
    provider: "twilio",
    async sendMessage({ to, body, statusCallbackUrl } = {}) {
      let message;
      try {
        message = await client.messages.create({
          to,
          body,
          ...(statusCallbackUrl ? { statusCallback: statusCallbackUrl } : {}),
          ...(normalizedMessagingServiceId
            ? { messagingServiceSid: normalizedMessagingServiceId, from: normalizedSenderPhoneNumber }
            : { from: normalizedSenderPhoneNumber }),
        });
      } catch (error) {
        // Only an explicit Twilio REST client rejection is proof of non-acceptance.
        // Codes alone, redirects, timeouts and 5xx responses remain uncertain.
        error.definitiveRejection = Number.isInteger(error.status) &&
          error.status >= 400 && error.status < 500 && error.status !== 408 &&
          Number.isInteger(error.code) && error.code >= 20000 && error.code < 30000;
        // Twilio's explicit REST 429 rejection confirms the message was not
        // accepted and is safe to retry after pacing. Other failures may have
        // an uncertain provider outcome.
        error.retryable = error.definitiveRejection && error.status === 429;
        throw error;
      }
      if (!message?.sid) {
        throw new Error("The SMS provider did not return a message ID.");
      }
      return {
        providerMessageId: String(message.sid),
        status: normalizeSmsDeliveryStatus(normalizeTwilioStatus(message.status)),
      };
    },
  };
};

export const resolveTwilioAccountConfiguration = ({
  config,
  env = process.env,
} = {}) => ({
  parentAccountSid: String(env.TWILIO_ACCOUNT_SID || "").trim(),
  targetAccountSid: String(
    config?.twilioAccountSid ||
      config?.providerAccountId ||
      "",
  ).trim(),
});

export const resolveTwilioWebhookAuthTokens = ({ accountSid, env = process.env } = {}) => {
  const normalizedAccountSid = String(accountSid || "").trim();
  if (!/^AC[0-9a-fA-F]{32}$/.test(normalizedAccountSid)) return [];
  let accountTokens = {};
  try {
    accountTokens = JSON.parse(String(env.TWILIO_WEBHOOK_AUTH_TOKENS_JSON || "{}"));
  } catch {
    return [];
  }
  const configuredValue = accountTokens && typeof accountTokens === "object" && !Array.isArray(accountTokens)
    ? accountTokens[normalizedAccountSid]
    : undefined;
  const candidates = Array.isArray(configuredValue) ? configuredValue : [configuredValue];
  const mappedTokens = [...new Set(candidates.filter((token) => typeof token === "string")
    .map((token) => token.trim()).filter(Boolean))];
  if (mappedTokens.length) return mappedTokens.length <= 2 ? mappedTokens : [];
  const primaryToken = normalizedAccountSid === String(env.TWILIO_ACCOUNT_SID || "").trim()
    ? String(env.TWILIO_AUTH_TOKEN || "").trim()
    : "";
  return primaryToken ? [primaryToken] : [];
};

export const resolveTwilioWebhookAuthToken = (options = {}) =>
  resolveTwilioWebhookAuthTokens(options)[0] || "";

export const validateTwilioWebhookSignatureForConfiguredTokens = ({
  authTokens,
  signature,
  url,
  params,
  validateSignature = validateTwilioWebhookSignature,
} = {}) => {
  const tokens = [...new Set((Array.isArray(authTokens) ? authTokens : [authTokens])
    .filter((token) => typeof token === "string").map((token) => token.trim()).filter(Boolean))];
  if (!tokens.length || tokens.length > 2) return false;
  let matches = 0;
  for (const authToken of tokens) {
    try {
      if (validateSignature({ authToken, signature, url, params: params || {} })) matches += 1;
    } catch {
      // A malformed signature is simply not a match for this configured key.
    }
  }
  return matches === 1;
};

export const getTwilioServerReadiness = ({ config, env = process.env } = {}) => {
  const problems = [];
  const { parentAccountSid, targetAccountSid } = resolveTwilioAccountConfiguration({ config, env });
  if (!/^AC[0-9a-fA-F]{32}$/.test(parentAccountSid) || !String(env.TWILIO_AUTH_TOKEN || "").trim()) {
    problems.push("Primary Twilio credentials are missing.");
  }
  if (!targetAccountSid) problems.push("This church has no explicitly configured Twilio account.");
  if (!resolveTwilioWebhookAuthTokens({ accountSid: targetAccountSid, env }).length) {
    problems.push("A webhook-signing credential is missing for this Twilio account.");
  }
  if (env.NODE_ENV === "production") {
    try { resolveTwilioStatusCallbackUrl({ env }); } catch { problems.push("The public Twilio status callback is not configured."); }
    try {
      const inboundUrl = String(env.TWILIO_INBOUND_CALLBACK_URL || "").trim();
      if (!inboundUrl || !isPublicTwilioCallbackUrl(inboundUrl)) problems.push("The public Twilio inbound callback is not configured.");
    } catch { problems.push("The public Twilio inbound callback is not configured."); }
  }
  const configuredInboundUrl = String(env.TWILIO_INBOUND_CALLBACK_URL ||
    `${String(env.AUTH_APP_BASE_URL || "https://www.worshipsync.net").replace(/\/$/, "")}/api/webhooks/twilio/sms-inbound`).trim();
  if (config?.providerVerification?.inboundCallbackVerified !== true ||
      config?.providerVerification?.inboundCallbackUrl !== configuredInboundUrl) {
    problems.push("The Twilio inbound callback is not verified for this configuration.");
  }
  return { ready: problems.length === 0, problems };
};

export const createSmsProviderForConfig = ({ config, env = process.env } = {}) => {
  if (env.WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY === "true") {
    const error = new Error("External SMS delivery is disabled for this development server.");
    error.statusCode = 503;
    error.code = "external_delivery_disabled";
    throw error;
  }
  const credentials = resolveTwilioAccountConfiguration({ config, env });
  const senderPhoneNumber = String(config?.senderPhoneNumber || "").trim();
  const messagingServiceId = String(config?.messagingServiceId || "").trim();
  if (!senderPhoneNumber || !credentials.targetAccountSid) {
    const error = new Error("Church-specific SMS sending configuration is incomplete.");
    error.statusCode = 503;
    error.code = "sms_provider_not_configured";
    throw error;
  }
  return createTwilioSmsProvider({
    accountSid: credentials.targetAccountSid,
    parentAccountSid: credentials.parentAccountSid,
    authToken: env.TWILIO_AUTH_TOKEN,
    messagingServiceId,
    senderPhoneNumber,
  });
};

export const createFakeSmsProvider = ({
  response = { providerMessageId: "fake_sms_message", status: "accepted" },
  sendMessage,
} = {}) => {
  const calls = [];
  return {
    provider: "fake",
    calls,
    async sendMessage(input) {
      calls.push(input);
      if (sendMessage) return sendMessage(input);
      return { ...response };
    },
  };
};

let smsProviderForServerTests = null;

export const setSmsProviderForServerTests = (provider) => {
  smsProviderForServerTests = provider || null;
};

export const getSmsProviderForConfig = (options) =>
  smsProviderForServerTests || createSmsProviderForConfig(options);

/** Reconstruct exactly the query Twilio received; ignore request origin/path. */
export const twilioStatusCallbackUrlForRequest = (base, req) => {
  if (!base) return base;
  const original = String(req.originalUrl || req.url || "");
  if (!original) return base;
  const url = new URL(base);
  const queryStart = original.indexOf("?");
  url.search = queryStart < 0 ? "" : original.slice(queryStart);
  return url.toString();
};
