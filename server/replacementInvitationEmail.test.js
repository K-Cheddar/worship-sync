import test from "node:test";
import assert from "node:assert/strict";
import { renderReplacementInvitationEmail } from "../email-templates/renderEmail.tsx";

test("replacement invitation email shows the service, team, explicit choices, and expiry", async () => {
  const rendered = await renderReplacementInvitationEmail({
    churchName: "First Church",
    teamName: "Worship Team",
    memberFirstName: "Alex",
    serviceName: "Sunday Worship",
    when: "Sunday, Dec 6, 10:00 AM EST",
    positionName: "Keys",
    acceptUrl: "https://example.test/schedule-response/secure?choose=accepted",
    declineUrl: "https://example.test/schedule-response/secure?choose=declined",
  });
  assert.match(rendered.text, /Hi Alex/);
  assert.match(rendered.text, /First Church/);
  assert.match(rendered.text, /Worship Team/);
  assert.match(rendered.text, /Sunday Worship/);
  assert.match(rendered.text, /Dec 6, 10:00 AM EST/);
  assert.match(rendered.text, /Keys/);
  assert.match(rendered.text, /not an assignment/i);
  assert.match(rendered.text, /48 hours after it is sent or when the service starts/i);
  assert.match(rendered.html, /Accept invitation/);
  assert.match(rendered.html, /Decline/);
});
