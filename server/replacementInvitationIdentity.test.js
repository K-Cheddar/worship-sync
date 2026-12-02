import test from "node:test";
import assert from "node:assert/strict";
import { replacementInvitationExpiry, replacementInvitationIntentId, replacementVacancyClaimId,
  replacementVacancyGeneration } from "./replacementInvitationIdentity.js";

const hashValue = (value) => value;
const schedule = (overrides = {}) => ({
  assignments: { occurrence: { "position::0": { primaryMemberId: "original" } } },
  responses: { occurrence: { "position::0": { memberId: "original", response: "declined", respondedAt: "2026-12-01T10:00:00.000Z" } } },
  primaryAssignmentCreatedAt: { occurrence: { "position::0": "2026-11-01T10:00:00.000Z" } },
  ...overrides,
});

test("replacement vacancy identity changes with the original assignment or decline generation", () => {
  const first = replacementVacancyGeneration({ schedule: schedule(), occurrenceId: "occurrence", cellKey: "position::0", hashValue });
  const reassigned = replacementVacancyGeneration({ schedule: schedule({ primaryAssignmentCreatedAt: { occurrence: { "position::0": "2026-11-02T10:00:00.000Z" } } }), occurrenceId: "occurrence", cellKey: "position::0", hashValue });
  const redeclined = replacementVacancyGeneration({ schedule: schedule({ responses: { occurrence: { "position::0": { memberId: "original", response: "declined", respondedAt: "2026-12-02T10:00:00.000Z" } } } }), occurrenceId: "occurrence", cellKey: "position::0", hashValue });
  assert.notEqual(first, reassigned);
  assert.notEqual(first, redeclined);
  assert.equal(replacementVacancyGeneration({ schedule: schedule({ responses: { occurrence: { "position::0": { memberId: "original", response: "accepted" } } } }), occurrenceId: "occurrence", cellKey: "position::0", hashValue }), null);
});

test("claim identity is per vacancy while each candidate invitation attempt has unique history", () => {
  const claim = replacementVacancyClaimId({ churchId: "church", scheduleId: "schedule", occurrenceId: "occurrence", cellKey: "position::0", hashValue });
  assert.equal(claim, replacementVacancyClaimId({ churchId: "church", scheduleId: "schedule", occurrenceId: "occurrence", cellKey: "position::0", hashValue }));
  const identity = { churchId: "church", scheduleId: "schedule", occurrenceId: "occurrence", cellKey: "position::0", vacancyGeneration: "g1", memberId: "candidate", hashValue };
  assert.notEqual(replacementInvitationIntentId({ ...identity, attempt: 1 }), replacementInvitationIntentId({ ...identity, attempt: 2 }));
  assert.notEqual(replacementInvitationIntentId({ ...identity, attempt: 1 }), replacementInvitationIntentId({ ...identity, vacancyGeneration: "g2", attempt: 1 }));
});

test("invitation expires at 48 hours or service start, whichever comes first", () => {
  const authorizedAtMs = Date.parse("2026-12-01T10:00:00.000Z");
  assert.equal(replacementInvitationExpiry({ authorizedAtMs, serviceStartsAt: "2026-12-10T10:00:00.000Z" }), authorizedAtMs + 48 * 60 * 60 * 1000);
  assert.equal(replacementInvitationExpiry({ authorizedAtMs, serviceStartsAt: "2026-12-02T10:00:00.000Z" }), Date.parse("2026-12-02T10:00:00.000Z"));
  assert.equal(replacementInvitationExpiry({ authorizedAtMs, serviceStartsAt: "2026-12-01T09:00:00.000Z" }), null);
});
