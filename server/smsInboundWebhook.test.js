import test from "node:test";
import assert from "node:assert/strict";
import {
  createSmsInboundWebhookHandler,
  normalizeTwilioSmsKeyword,
  resolveTwilioInboundCallbackUrl,
} from "./smsInboundWebhook.js";
import { smsConsentIdForChurchPhone } from "./smsConsent.js";

const makeHarness = ({ valid = true, authTokens = ["account-a-token"] } = {}) => {
  const docs = new Map();
  const key = (collection, id) => `${collection}:${id}`;
  const accountSid = `AC${"a".repeat(32)}`;
  const churchA = { id: "church_a", churchId: "church_a", provider: "twilio", twilioAccountSid: accountSid, senderPhoneNumber: "+14155550999", manualSmsEnabled: false };
  const churchB = { id: "church_b", churchId: "church_b", provider: "twilio", twilioAccountSid: accountSid, senderPhoneNumber: "+14155550888" };
  docs.set(key("churchMessagingConfigs", "a"), churchA);
  docs.set(key("churchMessagingConfigs", "b"), churchB);
  const phone = "+14155550123";
  const consentA = smsConsentIdForChurchPhone("church_a", phone);
  const consentB = smsConsentIdForChurchPhone("church_b", phone);
  docs.set(key("smsConsents", consentA), {
    consentId: consentA, churchId: "church_a", phoneNumber: phone, status: "opted_in",
    source: "web_form", consentVersion: "version", consentText: "consent text",
    verifiedAt: "verified", consentedAt: "consented", createdAt: "created",
  });
  const handler = createSmsInboundWebhookHandler({
    COLLECTIONS: { churchMessagingConfigs: "churchMessagingConfigs", smsConsents: "smsConsents", smsInboundCommands: "smsInboundCommands" },
    getDoc: async (collection, id) => docs.get(key(collection, id)) || null,
    hashValue: (value) => `h_${Buffer.from(String(value)).toString("hex")}`,
    nowIso: () => "2026-09-25T12:00:00.000Z",
    queryDocs: async (collection, filters) => [...docs.entries()]
      .filter(([docKey]) => docKey.startsWith(`${collection}:`))
      .map(([, value]) => value)
      .filter((value) => filters.every((filter) => value[filter.field] === filter.value)),
    requireFirestore: () => null,
    setDoc: async (collection, id, value, { merge = false } = {}) => {
      const old = docs.get(key(collection, id)) || {};
      docs.set(key(collection, id), merge ? { ...old, ...value } : value);
    },
    validateSignature: ({ authToken, signature }) => valid && signature === `signed:${authToken}`,
    getAuthTokensForAccount: (incomingAccountSid) => incomingAccountSid === accountSid ? authTokens : [],
    getCallbackUrl: () => "https://example.test/api/webhooks/twilio/sms-inbound",
  });
  const invoke = async ({ to = "+14155550999", body = "STOP", sid = "SM1", incomingAccountSid = accountSid,
    signature = "signed:account-a-token", optOutType } = {}) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      type(value) { this.contentType = value; return this; },
      send(value) { this.body = value; return this; },
    };
    await handler({
      headers: { "x-twilio-signature": signature },
      body: { To: to, From: phone, Body: body, MessageSid: sid, AccountSid: incomingAccountSid,
        ...(optOutType ? { OptOutType: optOutType } : {}) },
    }, res);
    return res;
  };
  return { invoke, docs, key, consentA, consentB, phone };
};

test("Twilio inbound callback URL fails closed in production without configuration", () => {
  assert.equal(
    resolveTwilioInboundCallbackUrl({ env: { AUTH_APP_BASE_URL: "https://app.test" } }),
    "https://app.test/api/webhooks/twilio/sms-inbound",
  );
  assert.throws(
    () => resolveTwilioInboundCallbackUrl({ env: { NODE_ENV: "production" } }),
    /TWILIO_INBOUND_CALLBACK_URL must be set/,
  );
});

test("STOP opts out only the church identified by the receiving sender and deduplicates callbacks", async () => {
  const h = makeHarness();
  const first = await h.invoke({ body: "STOP" });
  const repeat = await h.invoke({ body: "STOP" });
  assert.equal(first.statusCode, 200);
  assert.equal(first.contentType, "text/xml");
  assert.match(first.body, /<Response\/>/);
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_out");
  assert.equal(h.docs.has(h.key("smsConsents", h.consentB)), false);
  assert.equal([...h.docs.keys()].filter((item) => item.startsWith("smsInboundCommands:")).length, 1);
  assert.equal(repeat.statusCode, 200);
});

test("START restores a prior web opt-in and HELP does not send an automatic reply", async () => {
  const h = makeHarness();
  await h.invoke({ body: "STOP", sid: "SM_STOP" });
  await h.invoke({ body: "START", sid: "SM_START" });
  const restored = h.docs.get(h.key("smsConsents", h.consentA));
  assert.equal(restored.status, "opted_in");
  assert.equal(restored.optedOutAt, null);
  const help = await h.invoke({ body: "HELP", sid: "SM_HELP" });
  assert.equal(help.body, "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>");
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_in");
});

test("START restores a verified invitation signup after STOP", async () => {
  const h = makeHarness();
  h.docs.set(h.key("smsConsents", h.consentA), {
    ...h.docs.get(h.key("smsConsents", h.consentA)),
    source: "invite_signup",
    inviteId: "invite-1",
    signupOrigin: "church_invitation",
  });
  await h.invoke({ body: "STOP", sid: "SM_INVITE_STOP" });
  await h.invoke({ body: "START", sid: "SM_INVITE_START" });
  const restored = h.docs.get(h.key("smsConsents", h.consentA));
  assert.equal(restored.status, "opted_in");
  assert.equal(restored.optInAgainSource, "twilio_inbound");
  assert.equal(restored.inviteId, "invite-1");
});

test("Twilio Advanced Opt-Out commands are applied without duplicate keyword replies", async () => {
  const h = makeHarness();
  const stop = await h.invoke({ body: "an unrelated body", optOutType: "STOP", sid: "SM_ADV_STOP" });
  assert.equal(stop.body, "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>");
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_out");
  const command = [...h.docs.entries()].find(([id]) => id.startsWith("smsInboundCommands:"))[1];
  assert.equal(command.optOutType, "STOP");
  assert.equal(command.keyword, "STOP");

  await h.invoke({ body: "START", optOutType: "START", sid: "SM_ADV_START" });
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_in");
  await h.invoke({ body: "HELP", optOutType: "HELP", sid: "SM_ADV_HELP" });
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_in");
});

test("legacy providerAccountId configuration remains account-scoped for inbound STOP", async () => {
  const h = makeHarness();
  const config = h.docs.get(h.key("churchMessagingConfigs", "a"));
  delete config.twilioAccountSid;
  config.providerAccountId = `AC${"a".repeat(32)}`;
  h.docs.set(h.key("churchMessagingConfigs", "a"), config);
  const response = await h.invoke({ body: "STOP", sid: "SM_LEGACY_ACCOUNT" });
  assert.equal(response.statusCode, 200);
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_out");
});

test("START restores prior verbal or signed consent after STOP without an OTP verifiedAt", async () => {
  for (const source of ["admin_verbal", "admin_signed_form"]) {
    const h = makeHarness();
    h.docs.set(h.key("smsConsents", h.consentA), {
      ...h.docs.get(h.key("smsConsents", h.consentA)),
      source,
      verifiedAt: undefined,
      recordedAt: "2026-09-20T12:00:00.000Z",
      recordedByUid: "admin-1",
    });
    await h.invoke({ body: "STOP", sid: `${source}_STOP` });
    await h.invoke({ body: "START", sid: `${source}_START` });
    const restored = h.docs.get(h.key("smsConsents", h.consentA));
    assert.equal(restored.status, "opted_in", source);
    assert.equal(restored.verifiedAt, undefined, source);
    assert.equal(restored.optInAgainSource, "twilio_inbound", source);
  }
});

test("START does not restore a STOP record without complete prior consent evidence", async () => {
  const h = makeHarness();
  h.docs.set(h.key("smsConsents", h.consentA), {
    ...h.docs.get(h.key("smsConsents", h.consentA)),
    source: "admin_verbal",
    verifiedAt: undefined,
    recordedAt: "2026-09-20T12:00:00.000Z",
    recordedByUid: "admin-1",
    consentText: "",
  });
  await h.invoke({ body: "STOP", sid: "SM_NO_EVIDENCE_STOP" });
  await h.invoke({ body: "START", sid: "SM_NO_EVIDENCE_START" });
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_out");
});

test("START remains compatible with legacy verified web consent without provenance fields", async () => {
  const h = makeHarness();
  const consent = h.docs.get(h.key("smsConsents", h.consentA));
  delete consent.source;
  delete consent.consentVersion;
  delete consent.consentText;
  h.docs.set(h.key("smsConsents", h.consentA), consent);
  await h.invoke({ body: "STOP", sid: "SM_LEGACY_STOP" });
  await h.invoke({ body: "START", sid: "SM_LEGACY_START" });
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_in");
});

test("unsigned and ambiguous/unmapped sender callbacks never change consent", async () => {
  const invalid = makeHarness({ valid: false });
  const rejected = await invalid.invoke({ body: "STOP" });
  assert.equal(rejected.statusCode, 403);
  assert.equal(invalid.docs.get(invalid.key("smsConsents", invalid.consentA)).status, "opted_in");

  const unmatched = makeHarness();
  const ignored = await unmatched.invoke({ to: "+14155550777", body: "STOP" });
  assert.equal(ignored.statusCode, 200);
  assert.equal(unmatched.docs.get(unmatched.key("smsConsents", unmatched.consentA)).status, "opted_in");

  const unknownAccount = makeHarness();
  const rejectedAccount = await unknownAccount.invoke({ incomingAccountSid: `AC${"b".repeat(32)}`, body: "STOP" });
  assert.equal(rejectedAccount.statusCode, 403);
  assert.equal(unknownAccount.docs.get(unknownAccount.key("smsConsents", unknownAccount.consentA)).status, "opted_in");
});

test("inbound webhook validates against only the originating account token", async () => {
  const h = makeHarness();
  const parentTokenSignature = await h.invoke({ signature: "signed:parent-account-token", sid: "SM_WRONG_ACCOUNT_TOKEN" });
  assert.equal(parentTokenSignature.statusCode, 403);
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_in");

  const childTokenSignature = await h.invoke({ signature: "signed:account-a-token", sid: "SM_ACCOUNT_TOKEN" });
  assert.equal(childTokenSignature.statusCode, 200);
  assert.equal(h.docs.get(h.key("smsConsents", h.consentA)).status, "opted_out");
});

test("Twilio STOP, START, and HELP aliases normalize without sending a response", () => {
  assert.equal(normalizeTwilioSmsKeyword("unsubscribe"), "STOP");
  assert.equal(normalizeTwilioSmsKeyword("unstop"), "START");
  assert.equal(normalizeTwilioSmsKeyword("help please"), "HELP");
  assert.equal(normalizeTwilioSmsKeyword("availability"), "OTHER");
});
