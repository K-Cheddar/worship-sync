/**
 * Email-code sign-in delivery regression coverage. Uses the in-memory auth
 * store and an injected mailer; no message is sent to an email provider.
 */
process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";

const {
  authHandlers,
  COLLECTIONS,
  canSeedHumanBearerAuthForServerTests,
  getDoc,
  seedActiveHumanBearerForServerTests,
  setSendEmailForServerTests,
  setVerifyIdTokenForServerTests,
} = await import("../authService.js");

const createSession = () => ({
  destroy(callback) {
    callback?.();
  },
  regenerate(callback) {
    delete this.auth;
    callback?.();
  },
});

const createReq = ({ body = {}, session = createSession() } = {}) => ({
  body,
  headers: {},
  session,
  ip: "127.0.0.1",
  socket: { remoteAddress: "127.0.0.1" },
});

const createRes = () => ({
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

const skipUnlessInMemoryAuth = (t) => {
  if (!canSeedHumanBearerAuthForServerTests()) {
    t.skip("email-code delivery tests use in-memory auth only");
    return true;
  }
  return false;
};

const durationSecondsFromMessage = (textBody) => {
  const value = textBody.match(/This code expires in ([^.]+)\./)?.[1] || "";
  const minutes = Number(value.match(/(\d+) minutes?/)?.[1] || 0);
  const seconds = Number(value.match(/(\d+) seconds?/)?.[1] || 0);
  return minutes * 60 + seconds;
};

test("sign-in and resend emails preserve the code, CTA, and server expiry", async (t) => {
  if (skipUnlessInMemoryAuth(t)) return;

  const userId = "email_code_delivery_regression_user";
  const email = "email-code-delivery@example.com";
  const idToken = "email-code-delivery-test-token";
  const deviceId = "email-code-delivery-device";
  const sentEmails = [];

  setVerifyIdTokenForServerTests(async (token) => {
    assert.equal(token, idToken);
    return { uid: userId, email, name: "Email Code Test" };
  });
  setSendEmailForServerTests(async (payload) => {
    sentEmails.push(payload);
  });

  try {
    await seedActiveHumanBearerForServerTests({
      req: createReq(),
      userId,
      email,
      churchId: "email_code_delivery_regression_church",
    });

    const startResponse = createRes();
    await authHandlers.createHumanSession(
      createReq({ body: { idToken, deviceId, platform: "web", deviceLabel: "Test phone" } }),
      startResponse,
    );

    assert.equal(startResponse.statusCode, 200);
    assert.equal(startResponse.payload?.requiresEmailCode, true);
    assert.equal(sentEmails.length, 1);
    const firstEmail = sentEmails[0];
    assert.equal(firstEmail.subject, "Your WorshipSync verification code");
    assert.ok(firstEmail.htmlBody);
    assert.ok(firstEmail.textBody);

    const firstCode = firstEmail.textBody.match(
      /^([0-9]{6}) is your WorshipSync verification code\./,
    )?.[1];
    assert.match(firstCode || "", /^\d{6}$/);
    assert.ok(
      firstEmail.textBody.startsWith(
        `${firstCode} is your WorshipSync verification code.`,
      ),
    );
    assert.equal(
      firstEmail.htmlBody.match(/<p\b[^>]*>(\d{6})<\/p>/)?.[1],
      firstCode,
    );
    assert.equal(
      firstEmail.htmlBody.match(/data-skip-in-text="true">([^<]*)/)?.[1],
      `${firstCode} is your WorshipSync verification code.`,
    );
    assert.doesNotMatch(firstEmail.subject, /\d{6}/);
    assert.ok(
      firstEmail.textBody.includes(
        `#/login?code=${firstCode}&pendingAuthId=${startResponse.payload.pendingAuthId}`,
      ),
    );
    assert.ok(
      firstEmail.htmlBody.includes(
        `#/login?code=${firstCode}&amp;pendingAuthId=${startResponse.payload.pendingAuthId}`,
      ),
    );
    const firstChallenge = await getDoc(
      COLLECTIONS.emailCodeChallenges,
      startResponse.payload.pendingAuthId,
    );
    const actualTtlMs =
      new Date(firstChallenge.expiresAt).getTime() -
      new Date(firstChallenge.createdAt).getTime();
    assert.ok(actualTtlMs > 0);
    assert.ok(
      Math.abs(durationSecondsFromMessage(firstEmail.textBody) * 1000 - actualTtlMs) < 1000,
      "the displayed expiration should match the challenge TTL to the nearest second",
    );

    const resendResponse = createRes();
    await authHandlers.resendEmailCode(
      createReq({
        body: {
          idToken,
          pendingAuthId: startResponse.payload.pendingAuthId,
          deviceId,
          platform: "web",
          deviceLabel: "Test phone",
        },
      }),
      resendResponse,
    );

    assert.equal(resendResponse.statusCode, 200);
    assert.equal(resendResponse.payload?.success, true);
    assert.equal(sentEmails.length, 2);
    assert.equal(sentEmails[1].subject, "Your WorshipSync verification code");
    assert.notEqual(
      resendResponse.payload.pendingAuthId,
      startResponse.payload.pendingAuthId,
    );
    assert.equal(
      await getDoc(COLLECTIONS.emailCodeChallenges, startResponse.payload.pendingAuthId),
      null,
    );

    const secondEmail = sentEmails[1];
    const secondCode = secondEmail.textBody.match(
      /^([0-9]{6}) is your WorshipSync verification code\./,
    )?.[1];
    assert.match(secondCode || "", /^\d{6}$/);
    assert.ok(secondEmail.htmlBody);
    assert.ok(
      secondEmail.textBody.startsWith(
        `${secondCode} is your WorshipSync verification code.`,
      ),
    );
    assert.equal(
      secondEmail.htmlBody.match(/data-skip-in-text="true">([^<]*)/)?.[1],
      `${secondCode} is your WorshipSync verification code.`,
    );
    assert.doesNotMatch(secondEmail.subject, /\d{6}/);
    assert.ok(
      secondEmail.textBody.includes(
        `#/login?code=${secondCode}&pendingAuthId=${resendResponse.payload.pendingAuthId}`,
      ),
    );
    assert.ok(
      secondEmail.htmlBody.includes(
        `#/login?code=${secondCode}&amp;pendingAuthId=${resendResponse.payload.pendingAuthId}`,
      ),
    );
    const secondChallenge = await getDoc(
      COLLECTIONS.emailCodeChallenges,
      resendResponse.payload.pendingAuthId,
    );
    const secondTtlMs =
      new Date(secondChallenge.expiresAt).getTime() -
      new Date(secondChallenge.createdAt).getTime();
    assert.ok(secondTtlMs > 0);
    assert.ok(
      Math.abs(
        durationSecondsFromMessage(secondEmail.textBody) * 1000 - secondTtlMs,
      ) < 1000,
      "the resend expiry should match the new challenge TTL to the nearest second",
    );

    const verifyResponse = createRes();
    await authHandlers.verifyEmailCode(
      createReq({
        body: {
          pendingAuthId: resendResponse.payload.pendingAuthId,
          code: secondCode,
          deviceId,
          platform: "web",
          deviceLabel: "Test phone",
        },
      }),
      verifyResponse,
    );
    assert.equal(verifyResponse.statusCode, 200);
    assert.equal(verifyResponse.payload?.success, true);
  } finally {
    setVerifyIdTokenForServerTests(null);
    setSendEmailForServerTests(null);
  }
});
