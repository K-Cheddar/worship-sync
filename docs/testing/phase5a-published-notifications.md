# Phase 5A: Published schedule email notifications

**Phase 5A verdict (2026-11-30): COMPLETE.** The full required Firestore matrix ran with 39 passed, 0 failed, and 0 skipped tests. The tested notification paths have no unresolved integrity issues. The broader server suite still has three unrelated availability/intake and browser-bootstrap failures, recorded below.

## Existing infrastructure reused

- The authoritative `publishTeamSchedule` operation and its existing `teamSchedulePublicationEvents` outbox remain responsible for publication and publication-event recovery.
- The existing `teamSchedulingActions` collection and short-lived scheduling automation processor provide durable work, bounded claims, retries, and recovery.
- Existing schedule email templates, assignment response tokens, and Volunteer Portal response handlers provide grouped email and Accept/Decline links.
- Existing notification preferences, roster/account checks, `notificationIntents`, `notificationDeliveries`, and `deliveryKey` identities remain the source of delivery state and manual-send reconciliation. Manual and automatic email now use the same transactional intent and per-assignment coverage claims.
- Existing schedule SMS and assignment response workflows remain in place. This phase adds no automatic SMS channel or new response system.

## Verification environment

The local Firestore emulator was started with the repository Firebase configuration and demo project `demo-worshipsync`. `firebase emulators:exec` supplied the emulator host to the test process; the CLI's demo-project mode prevents non-emulated Firebase services from succeeding. Email dispatch in the integration tests uses controlled callbacks. No production Firestore, email provider, deployment, or index was used.

The local environment used Node 22.23.1, global Firebase CLI 15.26.0, and Java 25. The repository CI workflow uses Node 24 and `firebase-tools@14.4.0`. The CLI needed a repo-local `XDG_CONFIG_HOME` plus `DOTENV_CONFIG_PATH=NUL`, `CI=1`, and the Android Studio JBR on `JAVA_HOME` to start reliably. The remote CLI MOTD lookup warned that network access was unavailable; it did not prevent emulator startup.

From the repository root, the emulator setup and matrix command were:

```powershell
$env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.firebase-cli-appdata'
$env:DOTENV_CONFIG_PATH = 'NUL'
$env:CI = '1'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Remove-Item Env:DEBUG -ErrorAction SilentlyContinue
java -version
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "node --import tsx --test --test-concurrency=1 server/schedulingAvailabilityEmailIntegration.firestore.test.js server/schedulingAutomationProcessor.firestore.test.js server/schedulingCycles.firestore.test.js server/notificationBatches.firestore.test.js"
```

The Android Studio JBR path above was verified during Phase 5B and is also used by the Phase 5B matrix. If `java -version` fails, check that `C:\Program Files\Android\Android Studio\jbr\bin\java.exe` exists before changing the emulator setup or installing another runtime.

The full server command used the same environment:

```powershell
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "npm run test:server"
```

## Settings and activation

`automaticPublishedScheduleNotificationsEnabled` is false for existing and new churches by default. An administrator must explicitly confirm activation, and the existing church automation master and automatic email delivery setting must already be enabled. The server-side `SCHEDULING_AUTOMATION_EMAIL_ENABLED` gate and provider configuration are still required to send. Each team inherits or opts out with `automaticPublishedScheduleNotificationsMode`.

Settings saves use the existing revision-safe mutation and audit patterns. Activation and deactivation timestamps form authorization boundaries. Timing changes, cycle previews, draft preparation, and enabling the feature do not enqueue messages for already-published schedules. Automatic SMS stays disabled.

## Publication-to-notification lifecycle

1. A real Draft-to-Published transition reads current church and team settings in the authoritative publication transaction. If the church master, email setting, Phase 5A setting, and team inheritance permit email, that same transaction records a deterministic `teamSchedulingActions` row with the publication event, settings boundaries, and an assignment snapshot hash. It requires no cycle or availability form and makes no provider call.
2. The existing processor discovers standalone published-schedule actions through its bounded due-action queries, including when a schedule was published between processor runs. It claims the action and revalidates the schedule and activation boundaries. A lost claim cannot suppress intents belonging to a replacement claim.
3. `dry-run` remains read-only. `execute` creates or reuses durable recipient intents and does not contact the provider. `live` rechecks scope, publication, current assignments, roster/account state, contact, preference, timezone, server gate, and claims immediately before sending. Intent reconciliation runs before current recipient eligibility checks so removed or newly ineligible recipients cannot hide an interrupted send.
4. Unpublishing cancels unsent work. A provider receipt from a send already in flight remains authoritative. Assignment snapshot changes suppress unsent stale content and leave subsequent updates to the existing manual workflow. Republishing does not create a second logical notification identity or reset responses.

The operation identity is stable per church and schedule. A delivery intent identity includes the church, schedule, member identity, normalized email hash, channel, and sorted assignment slot coverage. Its provider idempotency key stays the same for retries of that exact payload. A newly added slot creates new coverage; already accepted slots are left out of a follow-up message. A holder change produces a different member identity for that slot. Historical ledger rows that predate holder identity remain valid accepted evidence.

## Recipient and message rules

- One email groups the recipient's current primary assignments across the schedule's occurrences. Shadows are excluded.
- Only current, active roster members with current team membership are eligible. Roster members do not need a linked WorshipSync account. Linked members must have an active account and membership and must allow schedule-assignment email in their saved notification preferences.
- Automatic schedule guest assignments remain excluded. The existing manual Send workflow continues to email schedule guests when they have a reachable address; manual behavior has not been removed. Inactive or archived roster members, disabled preferences, missing contacts, and unsupported automatic recipients are recorded as skipped intents with a reason.
- Recipients are keyed by member identity rather than email address. Two members sharing an address receive separate messages containing only their own assignments.
- The email reuses the existing template and signed assignment-response links. Accountless roster members can respond without creating accounts; signed-in responses and My Schedule remain unchanged. Existing responses are never reset by publishing, sending, retrying, or republishing.
- The church's configured timezone is required. Saved occurrence instants determine whether a service is still upcoming; malformed or missing instants are skipped safely. The church timezone formats the service time in the message. Provider acceptance is not confirmation of inbox delivery.

## Manual and automatic delivery reconciliation

Both manual and automatic sending transactionally claim the durable intent and each uncovered assignment slot before provider dispatch. Claims work even when automatic settings are off or the automatic action is missing, complete, canceled, or held for review. The existing `notificationDeliveries` ledger records provider acceptance with member identity, provider receipt, and accepted member IDs. Matching accepted coverage is suppressed slot-by-slot. `sentAt`, previews, and prepared intents are not treated as provider-accepted evidence.

The publication-action fence still serializes manual and automatic work while an action is active. Manual requests also use shared per-slot claims as a general fence. Manual delivery requires current permission, publication, position ownership, assignment, contact, account, preference, timezone, and claim checks before dispatch. A provider receipt is accepted only when it contains a provider message ID. A 429 is retryable; a definitive rejection is recorded as failed; a timeout, missing receipt, or interrupted send stays unknown for review. A repeated Send does not resend an unknown outcome. A new authorized manual send can rearm only safe pre-dispatch suppression after revalidating the current schedule and recipient. A clean manual completion releases the action for ledger reconciliation.

## Retry, recovery, and limits

- Provider rate limiting uses the same stable provider idempotency key and a bounded retry policy. The retry window stays inside the provider's idempotency retention window.
- Provider and manual send leases are five and fifteen minutes respectively; the per-provider-call timeout is 25 seconds. The manual request cap and concurrency bound keep a batch below the manual fence lease without renewal.
- Uncertain provider outcomes, expired send/action leases, changed recipient destinations, changed message content, and exhausted retry windows remain visible for review; they are not blindly resent. Late acceptance from the original claim remains authoritative and repairs intent and slot coverage.
- Action claims are leased and recoverable. Intent reconciliation is scoped by `operationId` and is performed independently of the current eligible audience, so changed or removed recipients do not erase existing intent history.
- A run reads at most 200 recipients, 400 actual assignment cells, and 500 operation intents. Manual sends use the same 200-recipient and 400-slot caps. A claim or acceptance transaction touches at most 402 documents (400 coverage rows, one intent, and one action); provider dispatch is limited to 12 recipient groups per run/request with concurrency 4. Oversized work is held for review before provider dispatch. Leaders should split the schedule or reduce its recipient/assignment count, then review any parked action before retrying.

## Firestore read behavior

Before stabilization, each automatic recipient dispatch reloaded the full audience, repeating roster, account, preference, and position reads for every recipient. Stabilization reads the assigned audience once for preparation and uses targeted roster, position, linked-account, membership, preference, and contact reads for each dispatching member. Manual Send now reads only the schedule's assigned roster IDs, involved position IDs, and owning team instead of listing the church-wide roster, positions, and teams. Schedule, settings, action-claim, and assignment-coverage state are still refreshed at dispatch boundaries. Durable outstanding intents are reconciled independently of the current audience. The Firestore measurement scenario observed **21 targeted roster reads for 10 assigned members**, under its `3 × N` ceiling of 30; repeated full-roster loading would scale with recipients × roster size.

## Firestore queries and indexes

The processor uses existing scoped/indexed `teamSchedulingActions` due-action queries; it does not scan historical schedules. Notification intents are looked up by the action's `operationId` using the existing single-field index. Schedule message history uses the existing schedule-source composite index. No change to `firestore.indexes.json` was needed, and no production index deployment was run.

## Verification

| Check | Result |
| --- | --- |
| `server/scheduleAssignmentEmailDelivery.test.js` + `server/publishedScheduleManualDeliveryFence.test.js` | 11 passed, 0 failed: expired leases, duplicate dispatch confirmation, stable idempotency on safe retry, accepted holder evidence, partial coverage, and manual/automatic claim fencing. |
| `server/accountTeamLeads.test.js` with delivery unit tests | Combined targeted run: 21 passed, 0 failed. Preference expectations now include the existing `availabilityRequests` category. |
| `server/notificationIntents.test.js` + `server/schedulingCycles.test.js` | 98 passed, 0 failed, 8 skipped. The skips are emulator-only intent cases; the complete Firestore matrix below ran without skips. |
| Focused `server/teamsApi.test.js` | 2 passed, 0 failed: invalid church time zone is rejected before delivery setup, and the in-memory route fails closed when durable delivery is unavailable. |
| Firestore matrix: `schedulingAvailabilityEmailIntegration.firestore.test.js`, `schedulingAutomationProcessor.firestore.test.js`, `schedulingCycles.firestore.test.js`, `notificationBatches.firestore.test.js` | **39 passed, 0 failed, 0 skipped.** This includes manual/automatic concurrency, interruption and recovery, late receipts, shared-address reassignment, changed contacts, preference/permission changes, guest behavior, and bounded roster reads. |
| Full `npm run test:server` under the Firestore emulator | **1,703 passed, 3 failed, 2 skipped** (1,708 total), completed in 470.5 seconds. The remaining failures are outside Phase 5A and listed below. |
| Relevant client Jest suites: `UserSection.test.tsx`, `localMediaCloudShare.lifecycle.test.tsx` | 14 passed, 0 failed. |
| Client `npm run type-check --prefix client` | Passed with 0 diagnostics; all five reported TypeScript errors were corrected. |
| Client `npm run lint:check --prefix client` | Passed. |
| Client `npm run build:heroku` | Passed. Vite printed CSS parser and chunk-splitting warnings; the build and service worker completed. |
| Changed server JavaScript `node --check` + `git diff --check` | Passed. |

The full server run's three remaining failures are:

- `teamAvailabilityWorkflow.test.js`: the legacy form purpose-change case expects HTTP 400 when adding `team_availability` to a form that had no purpose; the route returned 200. This is separate Team intake validation behavior.
- `teamIntakeRecipientConcurrency.test.js`: revoking a recipient immediately after the fixture issues it returned HTTP 404, “Individual request not found.” The route's recipient/church lookup did not find the ID returned by the fixture. This is separate Team intake recipient behavior.
- `volunteerBrowser.firestore.test.js`: the built public My Schedule browser scenario timed out waiting for the seeded “Alex Volunteer” button; the app remained on “Getting WorshipSync ready.” The focused Phase 5A Firestore scenarios and the other browser/API tests passed.

The two Phase 5A-related server checks that failed in the first full run now pass: schedule sending checks the church time zone before opening delivery, and the old in-memory guest-send test now asserts the durable-delivery fail-closed contract rather than a recipient-count payload that is not returned on error.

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
- Automatic schedule guest assignments and shadows are not email recipients. Manual email retains existing guest support. Automatic SMS, confirmation follow-ups, reminders, replacement invitations, and historical catch-up are out of scope.
- Provider acceptance does not prove inbox delivery. Uncertain provider or manual ledger outcomes require operator review.
- The repository provides the existing short-lived `process:scheduling-automation` CLI but does not define a recurring invocation for it. Before enabling this feature in production, confirm that the deployment's already-approved processor runner invokes `--live` often enough to consume published actions and retries. Phase 5A does not add a worker, configure Heroku Scheduler, or deploy production settings.
- Before production rollout, separately confirm provider configuration and sender policy, verify the existing processor invocation, and run a controlled real-church demo after the product owner authorizes production activation.

## Phase 5B readiness

**READY TO PROCEED TO PHASE 5B.** The required Phase 5A Firestore matrix completed with 39/39 passing and no skipped tests, and no unresolved notification integrity issue remains. The three full-server failures above are in separate Team intake and browser bootstrap paths. Phase 5B implementation remains out of scope for this closeout; production activation remains a separate task.
