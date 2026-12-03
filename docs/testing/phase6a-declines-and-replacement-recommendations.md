# Phase 6A: Declined assignments and replacement recommendations

## Architecture reused

Phase 6A adds no durable vacancy record, response type, replacement queue, candidate score store, or notification pipeline. A vacancy is derived from the current persisted `teamSchedules` document using the canonical primary holder and assignment response helpers, the current service occurrence set, saved staffing requirements, and the existing replacement invitation intents. A decline remains attached to its original holder until a leader explicitly changes the assignment or the volunteer changes their response.

The recommendations reuse `buildAutoFillPlan`'s eligibility and fairness rules and the same candidate row construction used by the manual assignment picker. Existing member data, availability, Time Off, roster/position qualifications, serving frequency, desired positions, schedule workload and cross-team conflict helpers remain authoritative. The UI exposes a bounded top-five list with explanations; it has no percentage, suitability score, or persisted recommendation state.

The existing `prepareReplacementInvitation`/`resolveReplacementInvitation` lifecycle, vacancy claim, Schedule messages drawer, current SMS consent/preview/approval/dispatch path, assignment mutation and leader response digest remain the only write and delivery paths. Opening Needs Attention and reviewing candidates is read-only. Assignment and invitation actions are explicit and separate.

## Canonical vacancy and leader visibility

An active vacancy is a declined **primary** assignment for an upcoming occurrence on a current, persisted, Published schedule whose team and service definition remain active. Current occurrence identity preserves grouped services. Ordinary empty positions, pending or accepted answers, shadows, expired services, removed occurrences, virtual schedules, Draft/unpublished schedules and archived schedules/teams do not appear.

The schedule workspace adds a compact, responsive **Needs attention** section with the church-local service name/date/time, team, position, volunteer who declined, invitation state and **Review candidates** action. It keeps the original assignment and response visible in the schedule. It does not duplicate ordinary staffing totals or create a separate dashboard. Invitation history distinguishes no preparation, sent/awaiting response, sending, retry pending, uncertain delivery, review required, ready/not sent and a closed invitation while the decline remains unresolved.

Recommendations explain position qualification, explicit available or unspecified availability, elapsed time since last service, schedule workload, preferred position and cadence context. Candidates with hard eligibility/assignment issues are omitted. An empty result explains there is no eligible candidate and retains the existing manual resolution workflow. An unanswered availability response is never described as confirmed availability.

## Digest and response behavior

The existing delayed, coalesced leader response digest remains the sole decline notification pipeline. Its entries use the current primary holder and canonical response helper, ignore stale answers for former holders or removed occurrences, format service time in the church timezone, and include the volunteer, service, position and kind of response. The schedule link carries the schedule and team context. The existing church/team authorization and leader notification preferences continue to apply.

An identical repeated answer is a no-op: it preserves `respondedAt`, does not persist a replacement schedule update, and does not enqueue another digest. Changed responses still use the existing coalescing window. A current acceptance or a successful authorized assignment change closes matching replacement invitations and releases the vacancy claim, including assignment edits on a schedule that has not previously been sent. No escalation sequence was added.

## Manual invitation compatibility and stale-state safeguards

Choosing **Choose for assignment** opens the existing assignment picker with the candidate selected; the leader still confirms through the established schedule mutation and its server validation. Choosing **Prepare invitation** opens the existing replacement form for explicit review. Neither action runs automatically on candidate selection. Provider calls remain behind the existing consent, preview, approval, dispatch and uncertainty checks.

Server preparation requires a valid configured church timezone and re-reads current schedule/team ownership and authorization, Published state, active occurrence and position, the declined primary holder and response, active team membership and position eligibility, explicit/recurring availability, Time Off/blockouts, occurrence assignment conflicts and vacancy/invitation claims. Reassignment or a response changing to accepted makes a saved candidate snapshot stale. The invitation path cannot be used to override a concurrently resolved vacancy. Existing sent and uncertain invitations remain visible and prevent incompatible competing preparation. Direct replacement assignment passes the recommendation's original declined-holder identity through the existing picker to the assignment endpoint; the server prevalidates the active occurrence/candidate and checks the same holder/declined response again in the schedule transaction before writing. Accountless signed assignment response links and My Schedule remain unchanged; no invitation accept/decline endpoint or token is added.

The query for replacement history is filtered to the current church, schedule source, source type and `replacement_request` purpose. The server's final invitation preparation is still authoritative if a UI snapshot is stale or history is unavailable. See **Limitations** for the bounded display page.

## Firestore queries and indexes

The UI derives vacancies from the selected schedule and current generated service period; it does not scan historical schedules. Candidate reads are scoped to the active team roster, position and existing bounded cross-team schedule-overlap helpers. Candidate output is capped at five. Current replacement-intent history has a schedule/purpose filter; invitation preparation uses its exact schedule, occurrence and cell vacancy claim and bounded active-intent lookup.

Two index declarations were added to `firestore.indexes.json`:

1. `notificationIntents`: `churchId`, `sourceId`, `sourceType`, `intentType`, then descending `createdAt` for replacement-request schedule history.
2. `notificationIntents`: `churchId`, `sourceId`, `sourceType`, `intentType`, `occurrenceId`, `cellKey` for exact vacancy invitation reconciliation.

Indexes were declared locally only. No production index deployment was performed.

The Firestore-emulator integration case instrumented one successful replacement preparation. It observed **25 handler get/query wrapper operations**: **23 point gets** and two queries (the credential query returned **1 document**; the exact active-invitation query returned **0**). The vacancy-claim and intent-identity transactions each read **1 document**. A separate bounded overlap-schedule query returned **1 schedule**; it ran after the handler observer was removed to confirm the indexed query shape and is not counted in the 25 handler operations. Counting returned/matched documents across these separate observations gives **27** (23 point-read results, one credential, one overlap result and two transaction reads). Fixture setup and later assertion reads are excluded.

## Phase 6B decisions still open

Phase 6A intentionally does not choose or implement a replacement acceptance workflow. Before Phase 6B, the product owner should decide:

- Which channel(s) an invitation may use, how SMS consent gates it, whether email is a fallback, and what the leader reviews before dispatch.
- Whether invitees respond through an accountless signed link, My Schedule, or both; token scope, expiry, revocation and identity behavior.
- What accept, decline, no response, expiry, reminder and leader-notification outcomes mean.
- Whether an acceptance directly replaces the declined primary, becomes a shadow or waits for leader approval; how the original holder/decline and response history are preserved.
- How simultaneous acceptance, reassignment, vacancy changes, retries and competing leaders are reconciled.
- When invitations close, whether they can be withdrawn/reissued, and how sent or uncertain outcomes are resolved without duplicate delivery.

## Limitations

- Schedule Messages and Needs Attention load at most 100 replacement intents in the filtered history request. If more pages exist and no invitation is found for a vacancy, Needs Attention labels history as incomplete and disables preparing another invitation. The leader can load older Schedule messages; a matching intent then updates the vacancy status. Recommendation preparation is server-revalidated and does not rely on an absent list row as authorization.
- Existing invitation response/acceptance is not implemented in Phase 6A; a sent invitation awaits the existing manual resolution path.
- Concurrent invitation claims remain protected by the existing transactional vacancy identity. The new Firestore integration case exercises preparation and stale vacancy revalidation; it does not itself orchestrate two simultaneous leaders against the live emulator.
- Existing unrelated client regression failures are tracked separately below. They must be cleaned up before production release.
- No production provider calls, deployment, index deployment, activation, scheduler configuration or new worker was performed.

## Verification

The documented Windows Firestore-emulator environment uses the Android Studio Java runtime, disables `.env` loading for the Firebase CLI, and targets only the demo project:

```powershell
$env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.firebase-cli-appdata'
$env:DOTENV_CONFIG_PATH = 'NUL'
$env:CI = '1'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Remove-Item Env:DEBUG -ErrorAction SilentlyContinue
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "npm.cmd run test:server"
```

The client suite is run separately to avoid server/client resource contention:

```powershell
npm.cmd test --prefix client -- --runInBand --watch=false --silent --json --outputFile=.phase6a-client-results.json
npm.cmd run type-check --prefix client
npm.cmd run lint:check --prefix client
npm.cmd run build --prefix client
```

| Check | Result |
| --- | --- |
| Focused Phase 6A recommendation, vacancy derivation and workspace tests | 3 suites, 20 tests passed. |
| Phase 6A replacement preparation integration under Firestore emulator | 1 selected test passed; verified timezone, qualification, explicit/recurring unavailability, Time Off, stale invitation and assignment rejection, valid manual replacement, invitation closure on unsent schedule reassignment, unchanged state/no provider call, and bounded read counts. |
| Digest and account-scope focused server tests | 28 tests passed under the Firestore emulator, including invalid-timezone retry retention and current-holder/current-occurrence filtering. |
| Full server suite under demo Firestore emulator | **1,759 passed, 0 failed, 2 skipped** (1,761 total). Command: `firebase.cmd emulators:exec --only firestore --project demo-worshipsync "npm.cmd run test:server"`. |
| Relevant schedule/message/response/My Schedule client suites | **10 suites, 148 tests passed.** The final review-loader wiring and three related assignment/history interactions also passed: 2 suites, 6 selected tests. |
| Full client Jest suite | **10,136 passed, 13 failed; 830/835 suites passed.** The 13 failures match the established baseline exactly across `store.test.ts`, `itemListSlice.test.ts`, `outlineHistoricalRevisions.integration.test.tsx`, `TeamsAndServices.test.tsx`, and `outlineCrossDeviceSync.pouch.test.ts`. The total grew by 9 tests from the 10,127-pass baseline; all added tests passed. Command: `npm.cmd test --prefix client -- --runInBand --watch=false --silent --json --outputFile=.phase6a-client-results.json`. |
| Client type-check | Passed: `npm.cmd run type-check --prefix client`. |
| Client lint | Passed with zero warnings: `npm.cmd run lint:check --prefix client`. |
| Client production build | Passed: `npm.cmd run build --prefix client`. Existing build output includes the security-fixture CSS parse warning and chunk-size/dynamic-import advisories. |
| Changed JavaScript syntax, Firestore index JSON parse and `git diff --check` | Passed for changed server JavaScript files and the index file. |

## Code review

**Scope:** Workflow review of Phase 6A schedule visibility, candidate ranking, replacement preparation, schedule response/digest behavior, scoped notification history, compatibility and persistence. This is not a production-readiness review.

**Comparison coverage:** Risk-scoped review of the complete Phase 6A diff, with targeted comparison against manual picker/Auto-fill, schedule responses, assignment mutation, replacement notification intents, message history and digest paths. Unrelated application surfaces were excluded. Tests inspected include the new decline/workspace/recommendation tests; replacement preparation/claim and notification history tests; canonical response/digest tests; and existing schedule assignment conflict and messaging tests.

### Findings

- **Critical:** None identified in the reviewed paths.
- **High:** None identified in the reviewed paths.
- **Medium:** The filtered schedule-history UI is capped at 100 intents; status for an older invitation may not be present on the first page. The workspace flags incomplete history and disables competing preparation, but the leader must load older Schedule messages to see the row.
- **Low:** The new real-emulator case does not run two simultaneous leader requests; concurrency relies on the existing vacancy transaction/claim implementation and existing handler concurrency tests.

### Product authorization status

All behavior changes are **Authorized** by the current Phase 6A request supplied 2026-12-01 and the confirmed team-scheduling and Volunteer My Schedule contracts. Phase 6B delivery/acceptance behavior remains unselected and is not implemented.

### Open questions / assumptions

Phase 6B product decisions are listed above. Recommendation summaries use current schedule workload and the existing fairness order; availability that is unanswered remains neutral. Current active team roster and qualification records are the existing eligibility authority.

### Verification gaps

No live-browser run was performed; the workspace, candidate panel and assignment actions were covered by React tests. Production providers, deployed Firestore indexes and production activation were intentionally outside this development verification.

| Changed production path | Relevant sibling and legacy consumers | Main failure and compatibility scenarios | Exact test command, execution result, CI inclusion, and runtime context | Status |
| --- | --- | --- | --- | --- |
| Active decline derivation and workspace display | Schedule grid, staffing summary, manual picker, public schedule and My Schedule response views | Decline vs pending/accepted/empty; primary vs shadow; grouped/removed/past occurrence; published/archive boundaries; local timezone; invitation history cap | `npm.cmd test --prefix client -- --runInBand --watchAll=false --runTestsByPath src/pages/Teams/schedule/scheduleDeclines.test.ts src/pages/Teams/schedule/ScheduleNeedsAttention.test.tsx src/pages/Teams/schedule/scheduleAutoFill.test.ts src/pages/Teams/schedule/useScheduleNotificationHistory.test.tsx src/pages/Teams/schedule/ScheduleMessagesPanel.test.tsx src/pages/Teams/schedule/ScheduleAssignmentPicker.test.tsx src/pages/Teams/schedule/ScheduleAssignmentPicker.placement.test.tsx src/pages/Teams/pages/TeamsSchedulesPage.test.tsx src/pages/Teams/ScheduleResponsePublic.test.tsx src/pages/__tests__/MySchedule.test.tsx` — 10 suites, 148 tests passed; final loader interaction: 2 suites, 6 selected tests passed | Pass |
| Candidate ranking and explicit assignment choice | Auto-fill, picker validation, cross-team conflict warnings | Decliner excluded; qualifications, availability/Time Off, recurrence, conflict, fairness, no-candidate; no automatic write | Above client suite and three targeted assignment interactions in `TeamsAndServices.test.tsx`; all passed | Pass |
| Replacement invitation preparation and stale snapshot guard | Replacement preview/send/resolve, assignment update, accountless signed response | Vacancy/response changes, candidate ineligibility, permission/ownership, competing claim, no dispatch on prepare | Full emulator command above: 1,759 passed, 0 failed, 2 skipped; Phase 6A handler integration passed | Pass |
| Response mutation and leader digest | Signed response, My Schedule, grouped-service answers, existing coalesced leader notifications | Identical repeat, former holder, current acceptance, church-local details/link, no duplicate digest | Full server suite plus focused `server/scheduleResponseDigest.test.js server/accountTeamLeads.test.js`: 28 focused tests passed | Pass |
| Filtered replacement history and indexes | Schedule Messages history, team-scoped messaging and legacy broad history | Foreign schedule/team, stale/missing intent, exact vacancy, pagination and bounded reads | Full server suite passed; `firestore.indexes.json` parsed successfully; `git diff --check` passed | Pass |

Production-context check: the Phase 6A invitation path was exercised through the real composed Teams auth handler with a Firestore emulator and fake SMS provider; the request did not call a provider. The React workspace and existing picker are covered by mounted/unit tests, not a live browser. CI inclusion depends on the existing Jest and server test configuration and was not inferred as a passing CI run.

### Pattern / learning opportunities

Derive leader workflow state from current schedule assignment/response plus existing invitation history. Keep invitation-history result caps visible to the UI so a missing row cannot be mistaken for proof that no intent exists. Existing server-side vacancy claims and candidate revalidation are the safety boundary for every later explicit action.

### Final readiness

**Development verification complete.** The full emulator-backed server suite, relevant client coverage, type-check, lint, production build, syntax/index checks and diff check passed. The full client suite reproduces the exact known 13-test failure baseline across the same five suites; nine additional tests pass. This is development-ready for Phase 6B product decisions, with no production rollout or activation included.

- **Cross-boundary review performed:** Yes
- **Sibling-pattern search performed:** Yes
- **Legacy/persisted-state compatibility reviewed:** Yes
- **Identity-switch test reviewed or added:** Yes; schedule-history hook scope guards and existing hook transition tests inspected.
- **Unmount/lifetime test reviewed or added:** Not applicable; this UI action does not start a durable background operation.
- **Contract round trip traced:** Yes; schedule holder/response, candidate IDs, invitation intent projection and client labels.
- **Validate/use security boundary reviewed:** Yes; server preparation re-resolves current authority and candidate state.
- **Retry-state authority reviewed:** Yes for the existing invitation dispatch/unknown outcome path; response-to-invitation acceptance belongs to Phase 6B.
- **Owner-retirement handoff reviewed:** Not applicable; no persistent Activity owner is introduced.
- **External side-effect adoption/compensation reviewed:** Yes; preparation is separate from approval and provider dispatch.
- **Authorization/data-projection reviewed:** Yes; current Teams scope authorizes schedule and assignment-position access.
- **Production entry point, runtime context, and test composition compared:** Yes for the composed server handler via Firestore emulator; no live-browser test was performed.

**Phase 6A verdict: COMPLETE for development and review.** **Phase 6B readiness recommendation: proceed to product decisions and design; do not activate or deploy production behavior as part of this phase.**
