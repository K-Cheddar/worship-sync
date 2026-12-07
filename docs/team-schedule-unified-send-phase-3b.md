# Phase 3B: Unified schedule sending

## Status and scope

This implementation adds one schedule-level **Send schedule** entry point for published schedules and a channel chooser for email or text. The delivery systems remain distinct. Email still uses per-recipient schedule delivery claims and the existing email provider; SMS still uses the existing reviewed, durable notification batch. The UI does not offer a combined send because assignment coverage and dispatch are channel-specific and the server has no atomic two-channel review contract.

The code is on `in-progress-3` at baseline `f1dce184d94bc99f3c88b0e1882c112f5cd54700`. Implementation is complete and ready for review. Verification results and their limits are recorded below; this is not a staging or production deployment claim.

## Phase 3A corrections

### Recipient history

The shared history merge deduplicates by intent ID, keeps the copy with the newest `updatedAt`, retains older pages, and orders rows by `createdAt` when timestamps are available. Recipient refreshes merge against the latest state inside the React state updater, so callback changes are not replaced by a stale closure. If refresh fails, existing history remains visible and the error is reported separately. Rows without timestamps retain stable insertion order.

### Delivery issue reconciliation

Ledger failures now enter the same reconciliation path as intent failures. Success evidence must match recipient, assignment generation, purpose, and channel. Accepted SMS evidence cannot clear email failure. A later accepted attempt can clear a definitive failure for its matching identity; an unknown or review-required delivery remains unresolved until authoritative evidence resolves that same attempt.

### Polling and reads

Pending/claimed work polls every 30 seconds. Scheduled retries use `nextAttemptAt` (with a 5-minute fallback for action-level retry state). An accepted SMS callback is checked with increasing intervals and stops after 10 minutes. Manual-review, terminal, and old callback states stop polling. Periodic requests read only the 10-row history page; full coverage aggregation runs on opening the center, explicit refresh, assignment-snapshot change while open, or after a relevant status change while open. Closed, hidden, or offline views do not run full aggregation; hidden/offline views skip the applicable timer tick. No realtime infrastructure was added.

## Existing workflows and boundaries

| Purpose | Review and delivery behavior retained |
| --- | --- |
| Published schedule email | New read-only eligibility endpoint, explicit recipient selection, representative rendered email preview, then current schedule email handler. The handler rechecks permission, selected recipients, schedule snapshot, preferences, contactability and assignment coverage. Up to 12 recipients dispatch synchronously per action; additional recipients require a new review. Provider acceptance is not inbox delivery. |
| Published schedule text | Existing authoritative recipient preflight, SMS consent/opt-out checks, selected audience, signed/durable batch preparation, explicit approval, bounded dispatch and batch-status polling. Channel readiness and server dispatch gates remain separate from automatic SMS settings. |
| Individual assignment messages | Existing per-intent preview/send and response-token handling remain purpose-specific. |
| Replacement invitations | Existing vacancy/candidate validation, invitation claim/expiry, acceptance and uncertain-send handling remain separate. |
| Availability requests and follow-ups | Existing form scope, nonresponder eligibility, response links and automatic settings remain separate. |
| General Teams and Services Messages | Retains its broader messaging responsibilities; the schedule workflow remains bound to the selected persisted schedule. |

Current email and SMS schedule coverage is independent. An accepted email prevents an email duplicate for the same applicable assignment generation. It does not suppress SMS in SMS's independent policy, and an SMS acceptance does not suppress email. Selecting both is intentionally unavailable; leaders review and authorize each channel separately. Opening either flow, searching, selecting or previewing does not send.

The first email audience is eligible assigned people with uncovered email assignment slots, capped at 12 selected volunteers per action. The server returns assignment counts, grouped assignment details, reasons for exclusions, and only the selected IDs that remain eligible. A previously contacted person can be selected if a current assignment is still uncovered. Guests remain eligible only under the existing schedule guest email rules. Shadow assignments are not an initial recipient audience. Email preference and contact checks are server-side.

The SMS flow retains its existing audience and retry rules. It does not inherit email's limit or semantics. Both flows distinguish selected people from assignment counts; the email preview shows one representative rendered message with explicit placeholders for personalized response links, and explains that assignment content varies by person.

## API and safety changes

`POST /api/churches/:churchId/team-schedules/:scheduleId/email-review` performs no dispatch. It requires schedule notification edit access, rejects draft schedules and out-of-bound schedules, and returns channel availability, recipient eligibility, grouped assignment information and a representative preview. It omits contact addresses and private response tokens.

An HMAC review token binds the exact selected recipient IDs, actor, church, schedule, and a stable hash of the schedule content/assignment generation for five minutes. The email send handler checks the same actor and schedule, current permission, current schedule snapshot, and selected IDs before using the existing durable delivery claims. Older clients without a token retain the existing compatible API path. Existing per-recipient claim and provider idempotency safeguards remain authoritative.

The email review read is bounded by 200 recipients and 400 assignment cells. Roster, position, membership, account, and delivery-ledger documents are read in `getAll` batches capped at 300 references per call; the number of batch calls is therefore bounded by schedule size rather than one RPC per volunteer or assignment. The additional route reads the selected schedule/team/church and recipient-related documents; it does not scan communication history or load all schedule history. These are source-based bounds, not measured production latency or billing measurements. SMS preflight and dispatch retain their current durable batch query limits.

## Test environment incident review

The workspace `.env` and `.firebaserc` identify the configured Firebase project as `worshipsync-d8e28`; no secrets are included here. The local Firebase configuration does not classify that project as development, staging or production. The available log `merge-in-progress-3-server-tests.log` is dated October 28, records 301 tests (299 passed, 0 failed, 2 skipped), and does not contain `authDesktopBroker` or `desktop_auth` test names. It therefore does not establish which two reported runs executed the desktop broker tests, or whether either run used an emulator. No remote read or write was performed, and the local log does not establish that any remote write succeeded.

The affected test source contains four `startDesktopAuth` calls. Each writes one `desktopAuthRequests/desktop_auth_<random UUID>` record. The tests use synthetic markers `device-1`, `device-exchange-1`, `device-expire-1`, and `device-fail-1`, with `userAgent: node-test` and test-only provider/platform values. The expiry and failed-completion cases can update their own records; the test does not log returned document IDs. If run twice against the configured remote project, the upper bound is eight random records, though the exact number of successful remote writes is unknown. Synthetic markers and timestamps around the run are the useful discriminators; no broad cleanup is justified.

To verify remotely, use a separately approved read-only service identity scoped to the configured project. After establishing the two run time windows from execution records, query only `desktopAuthRequests` for the four exact `deviceId` markers, `userAgent == node-test`, and those bounded windows, with a small result cap. Return only document IDs, marker, provider, platform, status, `createdAt`, `expiresAt`, and `ttlExpireAt`; omit secret hashes, exchange codes, user data, and all unrelated fields. If records are found, inspect each exact document with an authorized operator before any remediation. A confirmed synthetic record can be removed only by exact document ID after its fields and test window have been verified; do not delete pending or legitimate device records based on collection or provider alone. No cleanup is proposed without those exact matches and separate mutation authorization.

## Fail-closed server test modes

The ordinary runner now strips Firebase and provider credentials from the child environment, fixes the project ID to `demo-worshipsync`, points direct Firestore clients at a dead loopback endpoint, and blocks Firebase Admin initialization before app creation. Child processes inherit the sanitized environment. Firestore-backed integration tests are enabled only in explicit emulator mode. Emulator mode rejects non-loopback hosts and any project other than `demo-worshipsync`. There is no live external-integration test mode; tests must use fakes or the local emulator.

Supported PowerShell commands from the repository root:

```powershell
npm.cmd run test:server
npm.cmd run test:server:file -- --file server/scheduleEmailReview.test.js
npx.cmd --yes firebase-tools@14.4.0 emulators:exec --only firestore --project demo-worshipsync "npm.cmd run test:server:emulator"
```

Emulator verification requires Node dependencies, Firebase CLI, and a usable Java runtime. The CI job provides Java and starts the isolated emulator. The offline server suite passed for this change; a separate local full emulator attempt is described in the closeout below and is not counted as a clean emulator pass.

## Known boundaries and next phase

- Email delivery remains synchronous, with a limit of 12 recipients per action; the SMS operation retains its existing durable batch lifecycle.
- The message preview represents one selected recipient and uses placeholders for their personalized response links. It does not render every personalized email on the client.
- There is no combined-channel review, arbitrary composition, generic resend audience, or new confirmation-follow-up policy.
- The sending chooser is schedule-specific. Replacement, availability and general Messages redesign remain out of scope.
- Phase 3C may build durable schedule-change review and notification policy on these existing channel-specific safeguards; this phase does not begin change notifications.
- Remote Firestore write existence is unresolved until separately authorized read-only verification is completed.

## Verification and 31-point implementation report

### Verification distinctions

| Verification area | Result |
| --- | --- |
| Implementation completeness | Complete for Phase 3B scope; ready for code review. |
| Source-code verification | Reviewed the client handoff, API authorization/revalidation, query bounds, delivery boundary, and fail-closed test runner. |
| Automated client tests | Passed: 856 suites, 10,424 tests. |
| Safe server tests | Passed offline: 1,854 tests discovered; 1,689 passed and 165 emulator-only tests skipped. |
| Browser fixture tests | Passed for the communication center, publication review, and unified send flow at 360, 390, 768, 1024, 1280, and 1920 px. |
| Actual visual inspection | Inspected representative mobile and desktop screenshots for channel choice, email recipient/review, SMS recipient/review, communication center, and publication review. |
| Authenticated application verification | Not performed. Browser runs used isolated Playwright fixtures and mocked APIs. |
| Firestore emulator verification | Attempted locally, but no clean full-suite pass was established; see the exact limitation below. |
| Staging readiness | Not verified. No staging deployment or authenticated staging test was performed. |
| Production readiness/deployment | No production data was accessed and nothing was deployed. |

Commands and results on December 6, 2026:

- `npm.cmd run test:server` passed in the offline, fail-closed mode: 1,689 passed, 165 skipped, 0 failed (1,854 total).
- `npm.cmd test --prefix client -- --maxWorkers=2 --json --outputFile=$env:TEMP\worshipsync-client-full-final-result.json` passed: 856 suites and 10,424 tests.
- `npm.cmd run lint:check --prefix client` passed.
- `npm.cmd run type-check --prefix client` passed after correcting a test-only DOM element type assertion.
- `npm.cmd run build --prefix client` passed. Vite reported the existing large-chunk and mixed static/dynamic-import warnings; the build completed and generated the service worker.
- `npm.cmd run test:e2e:schedule-communication-center --prefix client`, `npm.cmd run test:e2e:schedule-publication-review --prefix client`, and `npm.cmd run test:e2e:schedule-send-workflow --prefix client` passed. The send workflow fixture exercised email review and SMS preparation but intercepted calls before any send/dispatch operation.
- `git diff --check` found no whitespace errors; Git emitted only line-ending conversion warnings for files that will be normalized to the Windows checkout convention.

The pinned Firebase CLI 14.4.0 could not be fetched because the npm registry request was denied (`EACCES`). The globally available Firebase CLI 15.13.0 then requested Firestore emulator 1.20.4, which also could not be downloaded. To keep the attempt local, the already cached Firestore emulator 1.19.8 was started on `127.0.0.1:8080` with the explicit `demo-worshipsync` project and `npm run test:server:emulator` was run against it. The emulator log showed transaction-lock timeouts and the test output showed failures; its final test summary was not retained, so exact emulator pass/fail counts are unavailable. This is an environment verification gap, not a claimed pass. Re-run the documented pinned CLI command on a machine with registry access and Java 17, or in CI, before relying on emulator coverage.

The emulator attempt used only a loopback listener and `demo-worshipsync`. No remote Firestore inspection, read, write, or cleanup was performed. Resolving whether earlier desktop broker tests created remote synthetic records still requires the separately scoped, read-only procedure above and its exact run windows.

### Required implementation report

1. **Phase 3A findings:** History refresh now prefers newer authoritative intent data without dropping older pages; delivery issues reconcile matching successful retry evidence while retaining uncertainty and channel boundaries; coverage polling is limited to active work, bounded callback checks, explicit/open-center refreshes, and relevant state changes.
2. **Potential historical remote writes:** Local evidence identifies configured project `worshipsync-d8e28` but does not classify its environment or establish successful remote writes. Four synthetic device markers can produce up to eight random `desktopAuthRequests` documents over the two reported runs. No remote data was accessed; a narrowly scoped read-only query and exact-record remediation plan are documented above.
3. **Test safeguards:** The ordinary runner removes workspace Firebase/provider credentials, pins `demo-worshipsync`, uses dead loopback endpoints, blocks Firebase Admin initialization, and passes a sanitized environment to child processes. Emulator mode requires a loopback Firestore host and the same explicit test project.
4. **Safe commands:** `npm.cmd run test:server` is offline by default; `npm.cmd run test:server:file -- --file server/scheduleEmailReview.test.js` runs a focused safe file; `npx.cmd --yes firebase-tools@14.4.0 emulators:exec --only firestore --project demo-worshipsync "npm.cmd run test:server:emulator"` runs emulator tests when the pinned CLI, emulator download, and Java runtime are available. There is no external integration mode.
5. **Existing architecture audit:** Published email uses recipient-level delivery claims and provider idempotency. SMS uses authoritative eligibility, consent/opt-out enforcement, durable reviewed batches, bounded dispatch, status polling, and its existing retry flow. Assignment communication, replacement invitations, availability requests/follow-ups, and general Messages retain their purpose-specific handlers.
6. **Prior UX problems:** Email and SMS entered through separate top-level actions and had different recipient, preview, confirmation, and outcome review steps. Leaders could not start from one channel choice or easily compare eligibility before entering a channel-specific flow.
7. **Unified workflow:** The schedule toolbar and communication center use one **Send schedule** entry. A compact channel chooser leads into the established email or SMS review flow, preserving each delivery backend.
8. **Leader workflow before/after:** Before, leaders selected email or text at different entry points and learned eligibility in separate experiences. Now they open Send schedule, select one channel, choose eligible people, review exclusions and the actual message, explicitly confirm, then return to updated communication status.
9. **Channel selection:** Email and text are offered as separate choices with availability context. Email and text messaging are not offered together because there is no safe combined review/dispatch contract. Provider setup status is explained before recipient review, and final send remains disabled when the selected provider is unavailable.
10. **Cross-channel semantics:** Coverage and duplicate prevention are channel-specific. Email acceptance does not suppress an SMS attempt and SMS acceptance does not suppress email. Neither is advertised as a fallback for the other; each channel is reviewed and authorized independently.
11. **Audience and selection:** Initial email targets volunteers with current uncovered assignment slots, supports individual selection, shows assignment/response context, and permits a previously contacted volunteer when a new assignment lacks email coverage. Email is capped at 12 selected volunteers per action. SMS retains its existing selected-audience and retry semantics. No generic resend or initial Awaiting-response audience was added.
12. **Server enforcement:** Email review validates permission, publication state, schedule bounds, recipient selection, preferences, contactability, and assignment coverage. A five-minute HMAC token binds actor, church, schedule, selected IDs, and the schedule/assignment snapshot; dispatch repeats authorization and freshness checks.
13. **Eligibility and exclusions:** The review distinguishes assigned, email-eligible, selected people, and selected assignment totals; recipients are grouped with assignments, and channel-specific exclusion reasons are shown without exposing contact addresses or private response tokens.
14. **Message previews:** Email shows a representative rendered message and subject with the selected volunteer's name, explains per-person assignment variation, and substitutes an explicit placeholder for each private response link. SMS retains the existing personalized body, compliance language, segment count, and prepared-batch review.
15. **Confirmation and stale review:** Opening, selecting, or previewing never sends. Email requires a separate **Confirm and send email** action; its signed review expires after five minutes and dispatch rechecks permissions, selected IDs, schedule revision, eligibility, and coverage. SMS retains its separate explicit approval and durable batch fence.
16. **Draft/publication behavior:** Draft actions use publication review. Canceling publication cancels the handoff; publish-and-continue proceeds to the Send schedule flow after publication succeeds. The flow itself does not publish or notify on open. Published-link and unpublication review behavior remains intact.
17. **Delivery and recovery:** Email continues through existing per-recipient delivery claims and the provider path, with synchronous sends capped at 12 recipients per action. SMS continues through durable batch preparation, bounded dispatch, status polling, retry, and recovery.
18. **Partial/uncertain outcomes:** Outcomes stay per recipient and per channel. Provider acceptance is not described as inbox delivery. Definitive failures can reconcile against matching successful retry evidence; uncertain provider outcomes remain unresolved until evidence for that same recipient, assignment generation, purpose, and channel resolves them.
19. **Communication center:** The center opens the unified workflow, refreshes relevant coverage/history after meaningful outcomes, preserves its existing purpose and filters, and avoids expensive full-coverage polling while closed. Periodic work polling reads the bounded history page; full coverage runs only on open/explicit refresh or relevant open-state changes.
20. **Other workflows:** The implementation reuses the existing drawer, button/search/checkbox primitives, schedule scope notice, SMS review, and communication-history surface. Replacement, availability, individual assignment, and general Messages flows remain separate and retain their own policies.
21. **API/data changes:** Added `POST /api/churches/:churchId/team-schedules/:scheduleId/email-review` and its review token. No duplicate assignment history or message copies are persisted; existing email claims and SMS durable preparation records remain the execution mechanisms.
22. **Permissions/privacy:** Review requires schedule-notification edit permission and current schedule access; send checks again. Payloads exclude private response tokens and contact addresses. Unauthorized, stale, altered-recipient, draft, or out-of-bound review requests are rejected.
23. **Performance/query cost:** Email review is capped at 200 recipients and 400 assignment cells and batches Firestore `getAll` calls at 300 references. It does not scan communication history or make a query per volunteer/assignment. These are source-level bounds, not production billing or latency measurements. Coverage polling is bounded as described above.
24. **Screenshots:** Unified send captures are in `test-results/schedule-send-workflow/` (all six chooser widths, 390/1280 email and SMS recipient/review states). Communication-center captures are in `artifacts/schedule-communication-center/`; publication-review captures are in `test-results/schedule-publication-review/`.
25. **Main files:** UI/API changes are in `ScheduleTab.tsx`, `ScheduleCommunicationSendFlow.tsx`, `ScheduleInitialEmailSendFlow.tsx`, `ScheduleInitialSmsSendFlow.tsx`, `ScheduleMessagesPanel.tsx`, `scheduleSendFocus.ts`, `server/scheduleEmailReview.js`, `server.js`, `server/notificationIntents.js`, `scripts/run-server-tests.mjs`, and `scripts/server-test-environment.mjs`; regression tests and the focused E2E fixture/scripts were added alongside them.
26. **Tests/results:** Focused history, polling, email/SMS review, provider-readiness, publication, and fail-closed runner tests passed; the full client and offline server counts, browser runs, type-check, lint, build, and the emulator limitation are recorded above. The emulator attempt is not represented as passing.
27. **Preserved behavior:** Church/team automatic notification defaults are unchanged. Manual channel choice is independent of automatic notification settings. Existing consent, opt-out, guest rules, response links, dedupe/claims, retries, provider callbacks, and SMS compliance safeguards remain authoritative.
28. **Limitations:** Email review/dispatch is synchronous and limited to 12 people per action. Email displays a representative message, not every personalized copy. Both-channel send, arbitrary composition, generic resend, per-publication channel overrides, and broader messaging redesign are not included.
29. **Phase 3C dependencies:** This phase establishes channel-specific review safeguards that future schedule-change work can reuse, but does not implement schedule edits/cancellation notifications, durable change review, or notification policy for schedule changes. Phase 3C remains separate work.
30. **Unresolved findings/release blockers:** Whether the older test runs wrote any remote synthetic desktop-auth records remains unknown pending separately authorized read-only verification. Full Firestore emulator verification is also unresolved because the pinned download was blocked and the cached-emulator run showed lock timeouts. No code-level blocker was found by the completed offline, client, build, lint, type-check, or fixture-browser checks; emulator verification should be rerun before merge/release confidence is based on it.
31. **Completion:** Phase 3B implementation is complete and ready for review on `in-progress-3`. Authenticated application, staging, and production deployment verification were not performed, and production deployment readiness is not claimed.
