# Phase 6B: Replacement invitations and volunteer responses

**Phase 6B development verdict: COMPLETE.** No production provider, Firestore project, deployment, activation, index deployment, automatic SMS, or new worker is part of this phase.

## Existing infrastructure reused

Phase 6B extends the Phase 6A vacancy and recommendation model. The current `teamSchedules` assignment and response remain authoritative; `notificationBatches` holds one stable claim per vacancy, while each `replacement_request` notification intent preserves a separate candidate/attempt history entry. The existing schedule message history and Needs Attention UI remain the leader entry points.

Email uses the existing Resend provider, `scheduleAssignmentEmailDelivery.js` claim/authorization/receipt lifecycle, `notificationDeliveries` coverage ledger, and authenticated provider webhooks. Manual SMS continues through the existing preview, consent, approval and dispatch flow. No automatic candidate selection or outreach is introduced.

## Invitation state and expiry

Invitation response state is independent of email delivery status:

| State | Meaning |
| --- | --- |
| `preparation` | A leader is reviewing a candidate invitation; no email has been dispatched. |
| `awaiting_response` | The provider accepted the explicitly authorized email and the volunteer may respond. |
| `accepted` / `declined` | The volunteer's confirmed response is durable and terminal. |
| `expired` | The 48-hour invitation period ended or service began, whichever came first. |
| `canceled` | A leader canceled the invitation. |
| `obsolete` | The vacancy, candidate, schedule, or eligibility conditions changed. |
| `delivery_review_required` | The provider outcome is uncertain and a leader must review it. |

Expiry begins at transactional dispatch authorization, after current checks and immediately before the provider call. Its deadline is `min(dispatchAuthorizedAt + 48 hours, serviceStartsAt)`. Reads and later preparation lazily reconcile expired invitations; no new worker is required. A single deterministic claim ID is retained per vacancy, while invitation identity includes the original holder/assignment/decline generation, candidate and attempt. This keeps expired or resolved history from hiding the current owner or reopening a later vacancy.

## Email response security

The email identifies the church, team, service, position, personalized greeting and expiry, and says the volunteer is being invited rather than already assigned. Accept and Decline links carry a purpose-specific HMAC credential scoped to the exact church, invitation and candidate. It grants no general Volunteer Portal or administrative access.

Opening the route performs a read-only GET. The volunteer confirms the selected Accept or Decline action through an explicit POST. The public response payload contains only invitation details needed for the decision; it excludes the original volunteer's identity and unrelated schedule information. The flow supports accountless volunteers and displays expired, canceled, obsolete, answered and delivery-review states.

## Transactional acceptance and stale-state handling

Acceptance re-reads the invitation, exact active claim, schedule, team, occurrence, position, candidate and church in the authoritative assignment transaction. It checks expiry, active publication, original holder and decline, current membership/position qualification, availability, Time Off and cross-team/overlapping assignment conflicts.

One transaction replaces the original declined holder, records the candidate's accepted response, updates primary-assignment creation metadata, records an audit of the original decline and accepted invitation, and releases only that invitation's vacancy claim. Provider calls do not occur inside the transaction. Repeated acceptance is idempotent, including after a later leader reassignment; it preserves the accepted outcome without repeating the assignment mutation or leader digest.

Declining leaves the original assignment and decline unchanged, records the invitation response, and releases its exact claim. Expiry, cancellation, unpublication/archive, occurrence removal, original-volunteer reacceptance, manual reassignment, or candidate ineligibility closes only the invitation still owning that claim. A candidate who gains a conflicting assignment before acceptance receives a stale-invitation result; the transaction marks that invitation obsolete and releases its claim without changing the declined assignment. A late authenticated provider receipt is retained as delivery evidence but cannot reopen a terminal invitation or release a successor's claim.

## Notification compatibility

Successful acceptance writes an ordinary primary assignment and normal assignment-creation timestamp, which Phase 5C uses for upcoming-service reminder eligibility. The replacement flow does not fabricate initial schedule-email acceptance and does not enqueue an assignment-confirmation follow-up. Existing 24-hour reminder spacing and Phase 5C current-coverage checks remain authoritative. Repeated responses do not enqueue another leader digest.

## Indexes

Phase 6B adds no index declaration. The flow uses exact document reads for the vacancy claim and intent, the existing Phase 6A schedule-scoped invitation-history indexes, and the existing `teamSchedules` church/date-overlap composites for transactional conflict checks. These declarations remain in `firestore.indexes.json`; no index was deployed.

## Verification

All emulator commands use the previously verified Windows Firestore setup with the demo project and controlled provider callbacks. `DOTENV_CONFIG_PATH=NUL` prevents local credentials from entering tests. The Firebase CLI may print a nonfatal remote MOTD/network warning.

| Check | Result |
| --- | --- |
| Changed JavaScript `node --check`, JSON parsing, and `git diff --check` | Passed after final server and test edits. |
| Client type-check and changed-file ESLint | Passed. |
| Replacement identity, token, email template and shared delivery unit tests | **16 passed, 0 failed.** |
| Focused schedule/public response and leader-panel Jest tests | **42 passed across 5 suites.** |
| Firestore Phase 6B integration matrix | **7 passed, 0 failed.** Covers reviewed accountless invitations, overlapping concurrent accepts, candidate conflicts, decline, expiry, cancellation, unpublish, reopened generations, late provider receipts, leader reassignment, and original-volunteer reacceptance. |
| Final notification-intent suite | **98 passed, 0 failed, 0 canceled** under the Firestore emulator. |
| Replacement preparation/ownership and preview race regressions | **9 passed, 0 failed** in focused reruns. The identical-decline/claim-release integration regression also passed in the emulator. |
| PublicApp invitation route shell | **1 passed** (18 unrelated tests filtered out). |
| Full server suite (single allowed run) | **1,755 passed, 6 failed** in the first run. The six failures were older replacement fixtures that lacked a current declined vacancy, plus the associated exact-claim response fixture. Those six tests passed in focused reruns after updating the fixtures and fixing preparation cleanup; the full suite was not repeated. |
| Production client build | Passed. Existing CSS parser, mixed dynamic-import, and large-chunk warnings remain. |

The entire client Jest suite is intentionally excluded; its known baseline is 10,136 passing and 13 unrelated failures. The full server-suite result is reported as run; its focused replacement regressions and the final notification-intent suite passed after the fixes, but no second full server run was made.

## Limitations and release boundary

Provider acceptance records the provider's receipt, not inbox delivery. Uncertain sends remain blocked for review until a provider receipt or leader action resolves them. Expiry reconciliation is lazy when an invitation is read or preparation resumes; there is no periodic worker. Real provider delivery, production activation, index rollout and production deployment remain separate release operations.

Optional Phase 6C is not necessary for the accepted Phase 6B requirements. Any later work should be justified by observed operator needs after exercising leader review of uncertain delivery and the accountless response path; no 6C behavior is implicitly approved here.

**Phase 6B completion verdict: COMPLETE.**
