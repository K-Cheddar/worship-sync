# Phase 4C: Replacement candidate selection and invitation preparation

## Outcome

Phase 4C makes the existing replacement recommendation useful for review before a leader chooses an assignment or invitation channel. It preserves the current candidate-ranking and final server-validation rules. No recommendation score, persisted candidate record, invitation acceptance flow, or delivery pipeline was introduced.

Previously, Needs attention showed a ranked list with limited context and a generic invitation action. Leaders could not compare channel readiness there, and availability that was unknown or unavailable was not clearly distinguished. Now the top five recommendation-eligible candidates show qualification or training, service availability, recent service, schedule workload, position preference and serving-target context. Up to three additional candidates with scheduling constraints appear separately for review. Availability that has not been submitted remains unknown; it is never labeled available.

## Assignment and invitation behavior

- The existing Auto-fill eligibility and fairness ordering still determines the recommended list. Candidates are described as eligible or needing review; no suitability percentage or new score is calculated.
- **Choose for assignment** continues through the existing picker and its confirmation and server checks. It remains available when email or text invitation delivery is unavailable. A review-only candidate can enter the picker only when the existing manual-assignment rules allow it.
- Email and text are separate explicit actions. The candidate list itself does not assign anyone, switch channels, send a notification, or accept an invitation.
- Preparing text uses the existing SMS preview/confirmation flow. Preparing email uses the existing email review flow. Server preparation revalidates the current vacancy and candidate; delivery still requires the existing confirmation and dispatch path.
- An unresolved, sent, or uncertain invitation continues to block competing preparation. If invitation history or channel eligibility has not loaded, the UI does not enable preparation.

## Channel eligibility projection

The client checks up to five recommended candidate IDs in one request when the review opens. The Teams-authorized endpoint verifies the published schedule, upcoming occurrence, declined primary assignment, team and position ownership, current active roster membership, church SMS settings and current delivery readiness. It returns only a per-channel status and a short reason; it does not return email addresses, phone numbers, consent records, or provider details. Candidate reads are capped at five and processed with bounded concurrency.

Email and text status distinguish available, missing contact, missing consent, withdrawn consent, channel disabled, provider unavailable, and unknown. The status is a point-in-time explanation for the leader. The existing replacement-intent preparation endpoint remains authoritative if the schedule, candidate, consent, or provider configuration changes before the leader acts.

The client scopes a response to its schedule, declined holder/response, invitation, and candidate versions. A changed scope makes the prior result unusable; reopening the panel or using Retry checks again. The eligibility route is read-only and does not create an intent or call a provider.

## Screenshots

The browser fixture uses the real candidate-review component, shared modal and SMS confirmation dialog with local fixture data. Screenshots show the initial review state at mobile and desktop widths.

![Replacement candidates at 390 pixels](../images/phase-4c-replacement-candidates-390.png)

![Replacement candidates at 1280 pixels](../images/phase-4c-replacement-candidates-1280.png)

## Verification

| Check | Result |
| --- | --- |
| Focused client scheduling suites (`scheduleAutoFill`, `ScheduleNeedsAttention`, `scheduleDeclines`, `ScheduleMessagesPanel`) | 4 suites, 39 tests passed. |
| Focused server Teams API suite (`server/teamsApi.test.js`) | 358 tests total: 344 passed, 0 failed, 14 skipped. The Phase 4C projection case verifies bounded candidate reads, no contact PII in the response, authorization/CSRF checks, current channel readiness, stale vacancy rejection, and no provider call. |
| Browser candidate-review fixture | Passed at 390, 768 and 1280 pixels. No horizontal overflow. Preparing text opened the existing SMS confirmation dialog; cancel left the vacancy unassigned and unsent. |
| Client type-check | Passed: `npm.cmd run type-check --prefix client`. |
| Client lint | Passed with zero warnings: `npm.cmd run lint:check --prefix client`. |
| Server syntax and `git diff --check` | Passed for the changed server files and working diff. |

The browser fixture does not run the full ScheduleTab against a live application backend. It mounts the real candidate-review component and confirmation UI, with local fixture callbacks for checking, preparation, and the assignment picker. The server regression exercises the composed handler using test storage and fake providers. No production email/SMS provider was called.

## Focused review and remaining limits

The changed paths were reviewed against the existing Auto-fill/manual-picker rules, replacement preparation and dispatch flow, vacancy state, and channel consent/preference helpers. Review confirmed that recommendation remains advisory, the server revalidates before preparation, the response omits contact PII, and each browser check covers no more than five candidates in one request.

The UI review should confirm that the recommendation and review-only grouping, the three-candidate review-only cap, and concise channel reason wording are clear to schedule leaders. No acceptance or response workflow is part of this phase. No production activation, deployment, or live notification was performed. Phase 4D product-owner review remains the next step.
