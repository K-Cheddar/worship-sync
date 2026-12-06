# Phase 3A: Schedule communication center

## Scope

Phase 3A reorganizes the selected schedule's existing message drawer around current volunteers, assignment responses and initial-notification coverage. It also closes the Phase 2 no-team activation edge case in `SchedulingAutomationPanel`. This phase does not add a new sending protocol or persistent communication summary.

## Architecture audit

| Information | Source of truth | Use and limitation |
| --- | --- | --- |
| Current schedule, team and publication state | Persisted `teamSchedules` document and the selected schedule context in `ScheduleTab.tsx` | Supplies period dates, occurrences and current assignment cells. Existing schedule authorization is applied by schedule handlers; this UI does not change those grants. |
| Current roster identity and guest names | Authorized team roster and `schedule.guests` | Names are shown without exposing phone numbers, email addresses or response tokens. A missing roster identity gets a neutral fallback. |
| Assignment response | `schedule.responses` read with the existing `readAssignmentResponse` semantics | Derived separately per current primary assignment. A person with mixed responses is not presented as fully accepted; expanded rows show each response. Shadow rows are visible as context and have no primary response or contact status. |
| Initial schedule contact coverage | `notificationDeliveries` records for `event: schedule.assigned`, matched to schedule, occurrence, cell, current holder and assignment generation | Only an accepted receipt for the current assignment counts as contact. A historic send to the same person cannot cover a newly assigned generation. Legacy evidence without a generation is accepted only under the existing exact legacy identity checks. Missing, ambiguous, failed reads, or records beyond the 1,000-record read cap produce unknown/incomplete coverage. The endpoint refuses a complete result when the schedule has over 400 current assignment cells. |
| Processing, purpose, channel and historical attempt status | `notificationIntents`, with SMS attempt enrichment from `smsDeliveryAttempts` in the existing history handler | Useful for progressive disclosure and recipient history. Intent state alone does not establish current assignment coverage or provider delivery. Email provider acceptance is not inbox delivery. SMS provider acceptance is distinct from a delivery callback. |
| Publication action and automation configuration | Existing published-schedule action/status enrichment and schedule notification settings | Describes queue/action readiness; queued work is not a provider receipt. No new publication or automatic-send behavior is introduced here. |
| Assignment acceptance/decline | Existing authenticated and personalized schedule-response endpoints | Current responses remain valid independently of email/SMS. This work does not change response validation or tokens. |
| Replacement invitations | Existing replacement-request intents and current replacement claim/vacancy logic | Shown in the existing progressive disclosure and preparation workflow. An invitation is not initial assignment coverage. Existing vacancy, candidate, permission, consent and send checks remain authoritative. |
| Availability requests and answers | Existing availability forms, recipients and responses | This is a pre-schedule workflow with separate history and eligibility. It is not converted into assignment response state. |

## Communication lifecycle and entry points

- Publication may queue the channels configured through existing church/team settings. The queue/action record and notification intents describe work and its processing. `notificationDeliveries` records the schedule assignment event and per-recipient accepted receipts; SMS callbacks are represented in SMS delivery attempts. A queued or provider-accepted email is not proof of inbox delivery.
- **Review schedule email** opens the existing schedule email review/confirmation workflow. Sending still requires its explicit action and server-side schedule permission and recipient rules.
- **Review schedule texts** opens the existing initial schedule SMS review flow. Reviewed individual assignment texts, response follow-ups and upcoming service reminders retain their existing intent/send handling and appear as separate purposes in history.
- Replacement preparation remains a separate vacancy-specific action; it does not assign a volunteer or dispatch a message by itself. Resolution and dispatch retain the existing server checks.
- The schedule drawer links to the broader Teams and Services Messages workspace for cross-schedule/general message work. Availability request composition/history remains in the availability workspace.
- No drawer open, filter, search, row expansion or refresh sends email or SMS. Recipient history is read when a person is expanded; schedule-level history and coverage continue through the existing selected-schedule hook. A member-specific request uses the current schedule authorization and is filtered by that member on the server.

## Processing, eligibility and unavailable evidence

Existing notification intents identify the source, purpose, recipient, channel, message preview and processing state. Reviewed work moves through `preview`/`ready`, a durable `sending` claim, then provider acceptance (`sent`) or a classified `failed`, `retryable_failure`, `suppressed`, `unknown` or `review_required` state. SMS attempt delivery facts are tracked separately (`accepted`, `sent`, `delivered`, `undelivered` or `failed`) and updated through the attributed status callback. Email provider acceptance is not a delivery callback. Ambiguous dispatch or interrupted work remains blocked for review; later SMS failure callbacks do not turn accepted work into a safe retry. Existing manual/automatic retry policies, attempt limits, review versions and provider idempotency remain in force. See the [SMS delivery state and retry contract](sms-foundation-architecture.md#state-identity-and-approval-contracts).

Recipient eligibility is resolved by each existing review/dispatch flow using its source-specific rules, contact preferences and available contact method; SMS additionally requires current channel configuration and valid consent. Suppression is a handled policy outcome, not automatically a system failure. Prepared-intent `preparationEligibility`, `suppressionReason` and `reviewReason` explain some existing outcomes in expanded history. The selected-schedule read does not expose a complete, authoritative contactability projection for every member, and this phase does not infer that someone lacks a contact method merely because no initial contact was accepted. It also cannot establish that an email reached an inbox or was read. Leaders can use the existing email/SMS review and history workflows for current eligibility details before acting.

## Read model and user-facing semantics

`scheduleCommunicationModel.ts` deduplicates people by member ID and reads their current primary assignments and shadows from the selected schedule. The main metrics count people with primary assignments, not assignment cells or attempts. “Contacted” means at least one current primary assignment has a provider-accepted contact; the row states how many current assignments are covered. It does not mean delivered, read, or fully covered. “Not yet contacted” is counted only when the coverage response is complete and every primary assignment has a known `not_contacted` row. Other missing coverage is displayed as unknown, not as zero.

Response summaries are independent of coverage. All assignments must be accepted for a person to appear in the accepted filter; any decline appears in the declined/attention workflows, while expanded details preserve mixed per-assignment responses. Attention focuses on declines and actionable delivery failures or uncertain/review states scoped to current assignment cells. Suppressed/not-applicable activity and ordinary pending volunteer responses are not treated as provider failures.

The main recipient list is derived from the currently selected schedule rather than a page of message attempts, so top-level people counts are not history-page totals. Schedule contact coverage is bounded server work and explicitly carries `complete`. The general message history remains cursor-paginated. A per-person query requests up to 100 cursor-page intents and may include the existing active replacement-claim enrichment; the UI sorts these by creation time and shows the 10 most recent items. It only reports older cursor-page history when the server supplies a next cursor, and links to full schedule history for it.

## Permissions, limits and rollout

The implementation adds no endpoint that sends or changes assignments. Schedule reads and recipient history continue through the existing `authorizeScheduleSource` boundary. The client shows no private contact fields. Existing dispatch paths still recheck their authorization, eligibility, SMS consent and uncertain-send safeguards.

`firestore.indexes.json` now declares the member-scoped schedule-history and schedule-delivery lookups. Those index declarations must be deployed through the normal infrastructure process; this change did not deploy them to a live Firestore project. Local tests use fake providers and do not exercise live Firestore index readiness, Twilio, email-provider callbacks or provider reconciliation.

The 400-cell and 1,000-record coverage bounds intentionally degrade to incomplete/unknown rather than fabricate coverage. Per-person history provides one page plus a link to the full paginated schedule history; further per-person pagination can be considered if leaders need to browse extensive histories without leaving the recipient detail.

## Verification artifact

`client/e2e/schedule-communication-center-fixture.html` and `client/e2e/schedule-communication-center.mjs` provide an isolated browser fixture without provider credentials or real sends. The responsive run covers 360, 390, 768, 1024, 1280 and 1920 CSS-pixel viewports. Screenshots are written to `artifacts/schedule-communication-center/`.
