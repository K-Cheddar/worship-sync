import test from "node:test";
import assert from "node:assert/strict";
import { renderScheduleAssignmentEmail } from "../email-templates/renderEmail.tsx";

const base = {
  churchName: "Grace Church",
  memberFirstName: "Alex",
  acceptUrl: "",
  declineUrl: "",
  reviewUrl: "https://example.test/respond",
  scheduleUrl: "https://example.test/#/my-schedule",
  serviceReminder: true,
};

test("upcoming service reminder shows confirmed status and a view action", async () => {
  const rendered = await renderScheduleAssignmentEmail({ ...base, assignments: [{ serviceName: "Sunday Worship",
    when: "Saturday, December 12, 2026 at 9:00 AM EST", positionName: "Sound, Slides", teamName: "Media",
    responseStatus: "accepted" }] });
  assert.match(rendered.text, /Hi Alex/);
  assert.match(rendered.text, /Grace Church/);
  assert.match(rendered.text, /Confirmed/);
  assert.match(rendered.text, /View Assignment/);
  assert.doesNotMatch(rendered.text, /Accept|Decline/);
});

test("mixed reminder positions state confirmation is still needed and offer Review & Respond", async () => {
  const rendered = await renderScheduleAssignmentEmail({ ...base, assignments: [
    { serviceName: "Combined Worship", when: "Saturday, December 12, 2026 at 9:00 AM EST",
      positionName: "Sound", teamName: "Media", responseStatus: "accepted" },
    { serviceName: "Combined Worship", when: "Saturday, December 12, 2026 at 9:00 AM EST",
      positionName: "Slides", teamName: "Media", responseStatus: "pending" },
  ] });
  assert.match(rendered.text, /Some assignments below still need your confirmation/);
  assert.match(rendered.text, /Confirmed/);
  assert.match(rendered.text, /Confirmation needed/);
  assert.match(rendered.text, /Review & Respond/);
  assert.doesNotMatch(rendered.text, /Accept all|Decline all/);
});
