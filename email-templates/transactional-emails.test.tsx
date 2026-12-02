import assert from "node:assert/strict";
import test from "node:test";
import { renderSignInCodeEmail } from "./renderEmail.tsx";

test("renders a continuous leading-zero sign-in code in both message formats", async () => {
  const code = "000042";
  const loginWithCodeUrl =
    "https://www.worshipsync.net/#/login?code=000042&pendingAuthId=pending-leading-zero";
  const { html, text } = await renderSignInCodeEmail(code, {
    loginWithCodeUrl,
    expiresIn: "2 minutes and 30 seconds",
  });

  const htmlCode = html.match(/<p\b[^>]*>(\d{6})<\/p>/)?.[1];
  const textCode = text.match(
    /Your WorshipSync verification code is:\s*(\d{6})/,
  )?.[1];
  const previewText = html.match(/data-skip-in-text="true">([^<]*)/)?.[1];

  assert.match(html, /<h1\b[^>]*>Your verification code<\/h1>/);
  assert.equal(previewText, "Use this code to sign in to WorshipSync.");
  assert.doesNotMatch(previewText || "", /\d{6}/);
  assert.equal(htmlCode, code);
  assert.equal(textCode, code);
  assert.ok(text.indexOf(code) < 120, "the code should appear near the start of the text body");
  assert.match(text, /This code expires in 2 minutes and 30 seconds\./);
  assert.match(html, /user-select:all/);
  assert.match(html, /-webkit-user-select:all/);
  assert.match(html, /-moz-user-select:all/);
  assert.match(html, /-ms-user-select:all/);
  assert.ok(
    html.includes(
      'href="https://www.worshipsync.net/#/login?code=000042&amp;pendingAuthId=pending-leading-zero"',
    ),
    "the sign-in CTA should retain the prefilled URL",
  );
  assert.ok(text.includes(loginWithCodeUrl));
});
