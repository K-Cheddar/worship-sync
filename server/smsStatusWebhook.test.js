import test from "node:test";
import assert from "node:assert/strict";
import { createSmsStatusWebhookHandler } from "./smsStatusWebhook.js";

const accountSid = `AC${"a".repeat(32)}`;
const senderPhoneNumber = "+14155550999";
const recipientPhoneNumber = "+14155550123";
const attemptIdentity = {
  churchId: "church-1",
  providerAccountId: accountSid,
  phoneNumberSnapshot: recipientPhoneNumber,
  senderPhoneNumberSnapshot: senderPhoneNumber,
  messagingServiceIdSnapshot: "",
};

const createResponse = () => ({
  statusCode: 200,
  payload: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.payload = payload;
    return this;
  },
});

const createHandler = ({ valid = true, attempt, authTokens = ["account-a-token"] } = {}) => {
  let saved = null;
  const handler = createSmsStatusWebhookHandler({
    getDoc: async () => attempt ? { ...attempt } : null,
    queryDocs: async () => (attempt ? [{ ...attempt }] : []),
    setDoc: async (_collection, _id, update) => {
      saved = update;
      Object.assign(attempt, update);
    },
    nowIso: () => "2026-09-23T12:00:00.000Z",
    validateSignature: ({ authToken, signature }) => valid && signature === `signed:${authToken}`,
    normalizeStatus: (value) => String(value || "").toLowerCase(),
    getCallbackUrl: () => "https://example.test/api/webhooks/twilio/sms-status",
    getAuthTokensForAccount: (incomingAccountSid) => incomingAccountSid === accountSid ? authTokens : [],
  });
  return { handler, getSaved: () => saved };
};

test("status webhook rejects invalid signatures", async () => {
  const { handler } = createHandler({ valid: false });
  const res = createResponse();
  await handler({ headers: { "x-twilio-signature": "bad" }, body: {} }, res);
  assert.equal(res.statusCode, 403);
});

test("status webhook is idempotent and does not regress delivered", async () => {
  const { handler, getSaved } = createHandler({
    attempt: {
      ...attemptIdentity,
      attemptId: "attempt_1",
      providerMessageId: "SM123",
      status: "delivered",
      outcome: "confirmed", acceptedAt: "2026-09-23T12:00:00.000Z",
    },
  });
  const req = {
    headers: { "x-twilio-signature": "signed:account-a-token" },
      body: { AccountSid: accountSid, From: senderPhoneNumber, To: recipientPhoneNumber, MessageSid: "SM123", MessageStatus: "sent" },
  };
  const first = createResponse();
  await handler(req, first);
  const second = createResponse();
  await handler(req, second);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(first.payload.updated, false);
  assert.equal(getSaved(), null);
});

test("status webhook advances a matching attempt", async () => {
  const { handler, getSaved } = createHandler({
    attempt: {
      ...attemptIdentity,
      attemptId: "attempt_1",
      providerMessageId: "SM123",
      status: "sent",
    },
  });
  const res = createResponse();
  await handler(
    {
      headers: { "x-twilio-signature": "signed:account-a-token" },
      body: { AccountSid: accountSid, From: senderPhoneNumber, To: recipientPhoneNumber, MessageSid: "SM123", MessageStatus: "delivered" },
    },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(getSaved().status, "delivered");
});

test("status webhook ignores a mismatched account, sender, recipient, or service", async () => {
  const { handler, getSaved } = createHandler({
    attempt: {
      ...attemptIdentity,
      messagingServiceIdSnapshot: `MG${"b".repeat(32)}`,
      attemptId: "attempt_1",
      providerMessageId: "SM123",
      status: "sent",
    },
  });
  for (const patch of [
    { AccountSid: `AC${"b".repeat(32)}` },
    { From: "+14155550888" },
    { To: "+14155550124" },
    { MessagingServiceSid: `MG${"c".repeat(32)}` },
  ]) {
    const res = createResponse();
    await handler({
      headers: { "x-twilio-signature": "signed:account-a-token" },
      body: {
        AccountSid: accountSid,
        From: senderPhoneNumber,
        To: recipientPhoneNumber,
        MessagingServiceSid: `MG${"b".repeat(32)}`,
        MessageSid: "SM123",
        MessageStatus: "delivered",
        ...patch,
      },
    }, res);
    assert.equal(res.statusCode, patch.AccountSid ? 403 : 200);
    if (!patch.AccountSid) assert.equal(res.payload.ignored, true);
  }
  assert.equal(getSaved(), null);
});

test("status webhook validates against only the originating account token", async () => {
  const { handler } = createHandler({ attempt: {
    ...attemptIdentity,
    attemptId: "attempt_1",
    providerMessageId: "SM123",
    status: "sent",
  } });
  const wrongAccountToken = createResponse();
  await handler({
    headers: { "x-twilio-signature": "signed:parent-account-token" },
    body: { AccountSid: accountSid, From: senderPhoneNumber, To: recipientPhoneNumber,
      MessageSid: "SM123", MessageStatus: "delivered" },
  }, wrongAccountToken);
  assert.equal(wrongAccountToken.statusCode, 403);

  const correctAccountToken = createResponse();
  await handler({
    headers: { "x-twilio-signature": "signed:account-a-token" },
    body: { AccountSid: accountSid, From: senderPhoneNumber, To: recipientPhoneNumber,
      MessageSid: "SM123", MessageStatus: "delivered" },
  }, correctAccountToken);
  assert.equal(correctAccountToken.statusCode, 200);
  assert.equal(correctAccountToken.payload.updated, true);
});

