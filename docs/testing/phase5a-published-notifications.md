# Phase 5A: Published schedule email notifications

**Implementation status:** Complete behind explicit opt-in settings. No production activation, deployment, index deployment, or live email test was performed.

## Existing infrastructure reused

- The authoritative `publishTeamSchedule` operation and its existing `teamSchedulePublicationEvents` outbox remain responsible for publication and publication-event recovery.
- The existing `teamSchedulingActions` collection and short-lived scheduling automation processor provide durable work, bounded claims, retries, and recovery.
- Existing schedule email templates, assignment response tokens, and Volunteer Portal response handlers provide grouped email and Accept/Decline links.
- Existing notification preferences, roster/account checks, `notificationIntents`, `notificationDeliveries`, and `deliveryKey` identities remain the source of delivery state and manual-send reconciliation.
- Existing schedule SMS and assignment response workflows remain in place. This phase adds no automatic SMS channel or new response system.

## Settings and activation

`automaticPublishedScheduleNotificationsEnabled` is false for existing and new churches by default. An administrator must explicitly confirm activation, and the existing church automation master and automatic email delivery setting must already be enabled. The server-side `SCHEDULING_AUTOMATION_EMAIL_ENABLED` gate and provider configuration are still required to send. Each team inherits or opts out with `automaticPublishedScheduleNotificationsMode`.

Settings saves use the existing revision-safe mutation and audit patterns. Activation and deactivation timestamps form authorization boundaries. Timing changes, cycle previews, draft preparation, and enabling the feature do not enqueue messages for already-published schedules. Automatic SMS stays disabled.

## Publication-to-notification lifecycle

1. A real Draft-to-Published transition reads current church and team settings in the authoritative publication transaction. If the church master, email setting, Phase 5A setting, and team inheritance permit email, that same transaction records a deterministic `teamSchedulingActions` row with the publication event, settings boundaries, and an assignment snapshot hash. It requires no cycle or availability form and makes no provider call.
2. The existing processor discovers standalone published-schedule actions through its bounded due-action queries, including when a schedule was published between processor runs. It claims the action and revalidates the schedule and activation boundaries. A lost claim cannot suppress intents belonging to a replacement claim.
3. `dry-run` remains read-only. `execute` creates or reuses durable recipient intents and does not contact the provider. `live` rechecks scope, publication, current assignments, roster/account state, contact, preference, timezone, server gate, and claims immediately before sending.
4. Unpublishing cancels unsent work. A provider receipt from a send already in flight remains authoritative. Assignment snapshot changes suppress unsent stale content and leave subsequent updates to the existing manual workflow. Republishing does not create a second logical notification identity or reset responses.

The operation identity is stable per church and schedule. Each recipient intent is stable per church, schedule, member identity, and email channel; provider idempotency keys remain stable across retry attempts. These identities are separate from each processor claim/run.

## Recipient and message rules

- One email groups the recipient's current primary assignments across the schedule's occurrences. Shadows are excluded.
- Only current, active roster members with current team membership are eligible. Roster members do not need a linked WorshipSync account. Linked members must have an active account and membership and must allow schedule-assignment email in their saved notification preferences.
- Schedule guest assignments remain excluded, matching the existing manual schedule email policy. Inactive or archived members, disabled preferences, missing contacts, and unsupported recipients are recorded as skipped intents with a reason.
- Recipients are keyed by member identity rather than email address. Two members sharing an address receive separate messages containing only their own assignments.
- The email reuses the existing template and signed assignment-response links. Accountless roster members can respond without creating accounts; signed-in responses and My Schedule remain unchanged. Existing responses are never reset by publishing, sending, retrying, or republishing.
- The church's configured timezone is required. There is no browser or UTC fallback. Provider acceptance is not confirmation of inbox delivery.

## Manual and automatic delivery reconciliation

Automatic sending checks the existing delivery ledger per recipient address, schedule, and assignment slot. Matching manually accepted sends are suppressed slot-by-slot. `sentAt`, previews, and prepared intents are not treated as provider-accepted evidence.

Manual schedule email and the automatic action share a transactional claim fence. A manual send releases the action for ledger reconciliation after it finishes cleanly. If a manual send or its ledger write has an uncertain result, or a manual claim expires during interruption, the action is parked for review instead of allowing an automatic resend. Explicit manual sending remains available after review.

## Retry, recovery, and limits

- Provider rate limiting uses the same stable provider idempotency key and a bounded retry policy. The retry window stays inside the provider's idempotency retention window.
- Uncertain provider outcomes, expired send leases, changed recipient destinations, changed message content, and exhausted retry windows remain visible for review; they are not blindly resent.
- Action claims are leased and recoverable. Intent reconciliation is scoped by `operationId` and is performed independently of the current eligible audience, so changed or removed recipients do not erase existing intent history.
- A run reads at most 200 recipients, 1,000 assignment slots, and 500 operation intents. Provider dispatch is limited to 12 recipients per run with concurrency 4. Oversized or ambiguous work is held for review.

## Firestore queries and indexes

The processor uses existing scoped/indexed `teamSchedulingActions` due-action queries; it does not scan historical schedules. Notification intents are looked up by the action's `operationId` using the existing single-field index. Schedule message history uses the existing schedule-source composite index. No change to `firestore.indexes.json` was needed, and no production index deployment was run.

## Verification

| Check | Result |
| --- | --- |
| Firestore integration file, including Phase 3D/4B regressions and Phase 5A publication, retry, concurrency, manual fence, stale claim, accountless response, guest exclusion, privacy, and interruption scenarios | 22 tests passed, 0 failed |
| Published-schedule Firestore scenario after the final stale-claim and recipient-policy changes | 1 test passed, 0 failed |
| `server/publishedScheduleManualDeliveryFence.test.js` | 3 tests passed, 0 failed |
| Focused `server/teamsApi.test.js` activation, manual-send grouping, accountless response, and Accept All cases | 4 tests passed, 0 failed |
| Client `SchedulingAutomationPanel`, `ScheduleMessagesPanel`, and notification-history Jest tests | 3 suites, 17 tests passed |
| `server/notificationIntents.test.js` | 87 passed, 2 failed, 8 skipped; the two failures are existing form-history tests whose fixtures omit `channel: "sms"`, required by the unchanged form-history filter. The Phase 5A schedule-history test passes. |
| `npm run lint:check --prefix client` | Passed |
| `node --check` on changed JavaScript files and `git diff --check` | Passed |
| `npm run type-check --prefix client` | Failed only on five existing errors in unchanged files: one in `client/src/containers/Media/localMediaCloudShare.lifecycle.test.tsx` and four in `client/src/containers/Toolbar/ToolbarElements/UserSection.tsx`. No modified file is named in those diagnostics. |

The Firestore tests use the demo project emulator and a controlled email provider. They do not contact a production email provider or exercise production credentials. The notification-intent suite's two form-history failures come from existing test fixtures that do not satisfy the unchanged SMS-only form-history filter; the feature's schedule-history test passes. The type-check diagnostics are in files untouched by this phase; those existing errors remain for a separate cleanup.

## Controlled demo steps

Use an isolated staging church and test email addresses only:

1. Confirm the staging server has `SCHEDULING_AUTOMATION_EMAIL_ENABLED=true` and its test email provider is configured.
2. As a church administrator, enable the church automation master and existing automatic email delivery, then explicitly enable published schedule email. Leave the test team inheriting the church setting.
3. Create or edit a test schedule with multiple future occurrences and primary roster assignments, including an accountless roster member. Publish it manually. Confirm a durable published-schedule action exists and no email was sent during the publication request.
4. Run the existing processor in `--dry-run` and confirm the action is discovered without writes. Run `--execute` and confirm recipient intents are durable with no provider calls. Inspect the recipient-scoped message history.
5. Only in staging, run `--live`; confirm provider acceptance counts, per-recipient assignment privacy, skipped reasons, signed response links, and that SMS was not sent. Exercise one Accept/Decline link and My Schedule for a signed-in test member.
6. Repeat the live run and confirm accepted messages are not resent. Unpublish a separate test schedule before dispatch and confirm its unsent intents are suppressed.

The CLI entry point accepts `--dry-run`, `--execute`, or `--live`, plus optional `--church=<id>`, `--team=<id>`, `--period=YYYY-MM`, and `--limit=<1..100>` arguments. Example staging read-only check:

```powershell
npm run process:scheduling-automation -- --dry-run --church=STAGING_CHURCH_ID --team=TEST_TEAM_ID --period=2026-12
```

## Limitations and rollout requirements

- Assignment edits after publication do not trigger automatic update emails. Leaders use the current manual update flow.
- Schedule guest assignments and shadows are not email recipients. Automatic SMS, confirmation follow-ups, reminders, replacement invitations, and historical catch-up are out of scope.
- Provider acceptance does not prove inbox delivery. Uncertain provider or manual ledger outcomes require operator review.
- The repository provides the existing short-lived `process:scheduling-automation` CLI but does not define a recurring invocation for it. Before enabling this feature in production, confirm that the deployment's already-approved processor runner invokes `--live` often enough to consume published actions and retries. Phase 5A does not add a worker, configure Heroku Scheduler, or deploy production settings.
- Before production rollout, separately confirm provider configuration and sender policy, verify the existing processor invocation, and run a controlled real-church demo after the product owner authorizes production activation.

## Phase 5B readiness

The durable publication action, grouped initial email, response links, privacy checks, manual reconciliation, and retry/review states provide a foundation for Phase 5B. Follow-up confirmations, upcoming-service reminders, and replacement invitations should each receive their own explicit product approval, stable intent identity, current-eligibility checks, and interruption/retry tests before implementation.
