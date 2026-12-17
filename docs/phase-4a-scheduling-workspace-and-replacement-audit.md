# Phase 4A: Scheduling workspace and replacement workflow audit

**Scope:** Read-only audit of the leader scheduling workspace, declined assignments, replacement selection, invitation resolution, and the next incremental improvements. Audited on `in-progress-3` at `d1034b78152652a79bd872da47612ce35212a3d5`.

## Executive summary

The scheduling grid should remain the leader’s primary work surface. The repository already has monthly and custom-period navigation, saved-schedule browsing, multiple grid layouts, compact staffing totals, assignment editing, availability/conflict warnings, response markers, a decline-focused **Needs attention** section, a schedule communication center, and reviewed replacement invitations. The replacement data model and delivery safeguards are already mature; Phase 4 should extend discoverability and context instead of rebuilding those systems.

The clearest usability gap is that the staffing total reports open positions without saying how many are empty versus declined, and the current declined-work section does not offer a one-action way to focus the grid on the affected slots. Candidate recommendations give useful schedule context, but channel reachability and consent are discovered later in invitation preparation. Pending, uncertain, expired, accepted, and failed invitation states exist in message history, but leaders must open that separate surface to review them.

**Recommended first implementation:** Phase 4B, a small readiness/filter refinement in the existing workspace: keep the total, add a compact empty/declined split and a single “needs attention” grid filter that focuses affected positions. Keep pending responses separately labeled; do not treat an unanswered assignment as a vacancy. Do not add a second dashboard.

## Current capabilities

| Workflow | Current behavior and source |
| --- | --- |
| Navigate and resume | `ScheduleTab` supports presets, custom date ranges, previous/next navigation, schedule selection, an all-schedules browser, and return from a saved snapshot to the current schedule. Period selection and persisted schedule identity are kept distinct. See [`ScheduleTab.tsx`](../client/src/pages/Teams/schedule/ScheduleTab.tsx) and [`ScheduleBrowserDialog.tsx`](../client/src/pages/Teams/schedule/ScheduleBrowserDialog.tsx). |
| Create, edit, publish | Virtual schedules become Draft on first persisted edit. Published schedules remain editable; leaders deliberately publish/unpublish. The toolbar exposes one lifecycle banner and review action. Publication and manual messages use distinct confirmation paths; draft schedules cannot be sent. See [`ScheduleWorkspaceToolbar.tsx`](../client/src/pages/Teams/schedule/ScheduleWorkspaceToolbar.tsx) and the [Team Scheduling contract](features/team-scheduling.md). |
| Assign and remove | Grid, transposed grid, and per-service board share assignment state and picker behavior. Empty slots say “Unassigned”; assigned cells expose response and availability warnings. Picker supports roster search, create member/guest, shadows, and conflict-aware replacement/swap flows. See [`ScheduleAssignmentPicker.tsx`](../client/src/pages/Teams/schedule/ScheduleAssignmentPicker.tsx), [`ScheduleGridCell.tsx`](../client/src/pages/Teams/schedule/ScheduleGridCell.tsx), and [`ScheduleBoardCell.tsx`](../client/src/pages/Teams/schedule/ScheduleBoardCell.tsx). |
| Staffing and responses | A compact total shows filled/required/open counts; each slot shows accepted, declined, or no response. A decline counts as open, while pending remains assigned and is shown separately. See [`scheduleRequirements.ts`](../client/src/pages/Teams/schedule/scheduleRequirements.ts) and [`ScheduleResponseIndicator.tsx`](../client/src/pages/Teams/schedule/ScheduleResponseIndicator.tsx). |
| Availability and conflicts | Existing member availability, recurring availability, blockouts, Time Off and cross-team conflicts inform picker eligibility/warnings. Explicit unavailability and hard conflicts block recommended candidates; unanswered availability remains neutral and is labeled as unspecified. |
| Replacement work | Active upcoming declines on persisted published schedules appear in **Needs attention**, with local service date/time, team, position, declining member, and invitation state. The ranked list is bounded and advisory; leaders choose either the normal assignment flow or a reviewed invitation. See [`ScheduleNeedsAttention.tsx`](../client/src/pages/Teams/schedule/ScheduleNeedsAttention.tsx), [`scheduleDeclines.ts`](../client/src/pages/Teams/schedule/scheduleDeclines.ts), and the [Phase 6A record](testing/phase6a-declines-and-replacement-recommendations.md). |
| Invitations and follow-up | Schedule Messages contains invitation preparation, reviewed email/SMS paths, close action, full intent history, delivery status, response state and expiry. Acceptance updates the assignment atomically; decline retains the original decline. See [`ScheduleMessagesPanel.tsx`](../client/src/pages/Teams/schedule/ScheduleMessagesPanel.tsx), [`ScheduleReplacementInvitationForm.tsx`](../client/src/pages/Teams/schedule/ScheduleReplacementInvitationForm.tsx), and the [Phase 6B record](testing/phase6b-replacement-invitations-and-responses.md). |
| Published changes and communication | Published editors get a change summary/review; authorized email/SMS changes use existing durable operation paths. The communication center summarizes recipients, responses, contact evidence, and attention with explicit incomplete-evidence labeling. See [`ScheduleChangeSummaryPanel.tsx`](../client/src/pages/Teams/schedule/ScheduleChangeSummaryPanel.tsx), [`ScheduleMessagesPanel.tsx`](../client/src/pages/Teams/schedule/ScheduleMessagesPanel.tsx), and the [Phase 3C.3 record](team-schedule-change-delivery-phase-3c3.md). |

## Findings, by importance

### P1 — Readiness total hides the reason a position is open

**Observed UX friction.** The summary gives an aggregate open-position number. The grid and the separate Needs attention list explain individual rows, but a leader with several services must visually reconcile those surfaces to see how many slots are empty versus declined. The summary already derives accepted and declined counts internally, so this does not require another data model.

**Recommendation.** Retain the compact desktop total and show a short breakdown (for example, “2 empty · 1 declined”) beside the open count. Add one “Needs attention” grid filter or jump action for empty and declined staffing slots; preserve a separate pending-response indicator. Keep the grid as the only place assignments are edited.

### P2 — Candidate reachability is discovered late

**Observed UX friction.** Candidate rows explain qualification, availability, serving load and preference. Email contact, phone/consent readiness, and channel-specific preparation eligibility are resolved only in the invitation flow. A candidate can look suitable for scheduling and then prove unusable on the selected communication channel.

**Recommendation.** In Phase 4C, show only channel-readiness facts the existing authoritative preparation path can establish. Make the distinction explicit: schedule eligibility is a hard requirement; workload/preference is advisory; unanswered availability is unknown; email/SMS readiness applies only to that channel and can change before dispatch. Keep final checks server-owned and do not rank candidates by inferred availability.

### P2 — Invitation follow-up is a separate navigation step

**Observed UX friction.** Needs attention shows the current invitation summary, while invitation actions and detailed outcomes live in the collapsed “Replacement invitations and full message history” section of Schedule Messages. This keeps the grid compact, but leaders managing several declines must open the communication center and find the corresponding history rows to distinguish responses and delivery problems.

**Recommendation.** In Phase 4D, link each affected row to the existing invitation entry in Schedule Messages (or open the center focused on that row). Reuse the current response and delivery labels; do not copy a second mutable status list into the grid.

### P3 — Older closed invitation history is not summarized in Needs attention

**Confirmed UI limitation.** The initial schedule-history read loads ten intents. The server separately injects the current active vacancy-claim owner, so pagination cannot hide the invitation that currently blocks a second invitation. However, `replacementInvitationsHaveMore` is not consumed by `ScheduleTab`; an older, already-closed invitation can be outside the first page while Needs attention says “no replacement invitation prepared.” Its full outcome remains available by paging Schedule Messages. This can obscure history but does not bypass the active-claim/generation checks or permit a competing active request. See [`useScheduleNotificationHistory.ts`](../client/src/pages/Teams/schedule/useScheduleNotificationHistory.ts) and `server/notificationIntents.js`.

**Recommendation.** In Phase 4D, expose a concise history-incomplete cue or direct link when older invitations exist. Preserve the current status-unavailable state on failed reads; never use an absent history row to authorize a new invitation.

### Existing interaction patterns worth preserving

- Compact desktop grids remain available; the service board is the responsive, card-based alternative. Do not enlarge every desktop control to mobile dimensions.
- Empty and declined are both open staffing needs but remain visually/data-wise distinct; pending means assigned without a response.
- A decline leaves the original holder and decline visible until the leader manually reassigns or a replacement accepts.
- Candidate recommendations are advisory and do not assign or send. Availability unknown is not represented as available.
- Schedule Messages remains the communication center. Change review, manual send, automatic publication notifications, consent, and operation tracking retain their separate authorization boundaries.

## Replacement lifecycle and correctness review

| Transition | Verified behavior |
| --- | --- |
| Assignment created → response | Current holder and response determine state. Only a current, upcoming, primary declined slot on an active published schedule is surfaced as a replacement need. Empty slots, pending/accepted slots, shadows, past or removed occurrences, virtual/unpublished schedules, and archived teams are not decline vacancies. |
| Volunteer declines | The original assignment and declined response remain visible. Staffing fill treats the cell as open. Needs attention identifies the slot and loads invitation status. |
| Candidate selected | Recommendations reuse Auto-fill eligibility/fairness and picker warnings. No automatic write or outreach occurs. Assignment replacement rechecks that the same holder still has the current decline. |
| Invitation prepared/sent | Preparation is not delivery or assignment. Email is explicitly reviewed; SMS keeps its existing consent and approval requirements. A stable vacancy claim and generation bind original holder, assignment creation and decline response. One active invitation owns a vacancy at a time. |
| Candidate responds | Public link open is read-only; response requires an explicit action. Acceptance rechecks current schedule, vacancy, candidate eligibility, availability and conflicts in the authoritative transaction; it assigns and records acceptance together. Decline leaves the original assignment unchanged. Repeats are idempotent. |
| Invitation expires, closes, or becomes stale | Expiry is lazily reconciled at invitation reads/preparation. Cancellation, unpublish/archive, reassignment, response change, occurrence change, or candidate ineligibility closes only the invitation that still owns its claim. Late provider receipts preserve delivery evidence without reopening a terminal invitation. |
| Multiple vacancies / competing responses | Each cell has its own vacancy generation/claim. Concurrent leaders or responses cannot acquire a second active invitation or assign twice; existing transaction/claim safeguards remain the correctness boundary. |

No defect was found in the reviewed lifecycle that could make a decline disappear or make an accepted invitation resolve the wrong vacancy. Potential UI limitation: expired status is refreshed lazily when relevant history/preparation is read, not by a background worker; this matches the approved Phase 6B contract.

## Scenario walkthroughs

| Scenario | Current behavior and what works | Friction / correctness concern | Recommended improvement |
| --- | --- | --- | --- |
| **A — Prepare a monthly schedule** | Open the month or custom range, browse/select a saved schedule, assign through any layout, review open positions and response markers, inspect availability/conflicts, then use Review & Publish. Drafts remain private; edits do not silently send. | Total open count does not split empty from declined, and multiple controls are distributed between toolbar, More menu, grid and Members panel. No correctness gap found in the traced flow. | 4B readiness split and grid filter; retain current lifecycle actions and compact layouts. |
| **B — Respond to a decline** | A current published-schedule decline appears above the grid with service, position and decliner. Review candidates shows eligibility context; leader can choose assignment or prepare a reviewed invitation. | The leader switches from the alert to a picker or message drawer. Candidate channel readiness comes later. Server-side stale-decline rechecks prevent acting on an obsolete row. | 4C clarify eligibility vs advisory facts and expose channel readiness where authoritative. Keep the explicit action and server validation. |
| **C — Manage several replacement needs** | Needs attention lists each current upcoming declined slot; grid open count includes declines and ordinary empty slots. Multiple vacancy claims are independent. | Ordinary empty positions do not join the decline list, and open total alone does not reveal the mix. Scanning across dates/layout can be slow. | 4B give one filter/jump across empty and declined positions in the existing grid. |
| **D — Follow up on invitations** | Invitation state distinguishes preparing, awaiting response, accepted, declined, expired, canceled, obsolete, delivery review, retry and uncertain outcomes; Schedule Messages retains per-intent delivery history and close/review actions. | Follow-up requires opening a separate drawer and, for full history, expanding its invitation section. Capped history or failed refresh must remain visibly incomplete. | 4D deep-link affected grid row to its existing invitation history and keep refresh/error states explicit. |
| **E — Edit a published schedule** | Change Summary compares saved publication baseline with current assignments. A leader can review exact communication scope and authorize existing email/SMS operations; operation state is durable and recoverable. | Communication status is separate from response status by design and requires the change/message surfaces. No duplicate-send defect was identified in the documented paths. | Preserve separate review/send authorization and existing operation tracking; improve navigation only if leaders need a direct link from the changed cell. |

## Browser and source evidence

- Source review covered `ScheduleTab`, toolbar, grid and board cells, staffing calculation, assignment picker, Needs attention, notification-history hook, message center, replacement invitation form, replacement identity, notification dispatch/resolution paths, the Team Scheduling contract and Phase 3C/6A/6B records.
- Ran the isolated local-fixture browser check `npm.cmd run test:e2e:schedule-communication-center`. It exercised the real message-center UI with intercepted/local fixture data at 360, 390, 768, 1024, 1280 and 1920 px. It passed the layout and overflow checks, filters, lazy recipient history, no-send-on-open/read and Escape focus restoration. The checked-in 1280 px screenshot is [`phase-4a-schedule-messages-1280.png`](images/phase-4a-schedule-messages-1280.png); the responsive 390 px view is [`phase-4a-schedule-messages-390.png`](images/phase-4a-schedule-messages-390.png).
- The message-center fixture screenshot demonstrates the existing distinction between assignment response and contact/delivery attention, including incomplete evidence. It does not prove live production behavior. No authenticated production browser or production data was accessed. The local browser host was unavailable for manual in-app navigation; no behavior is claimed as manually observed in a running live workspace.
- No standalone UX/product-design skill is present in the available skills. The audit used the Team Scheduling feature contract, repository product/live-workflow guidance, schedule mutation safety guidance, the Phase 6A/6B implementation records, and the existing availability UX review as design precedent.

![Schedule Messages at 1280 px](images/phase-4a-schedule-messages-1280.png)

![Schedule Messages at 390 px](images/phase-4a-schedule-messages-390.png)

## Incremental implementation roadmap

The repository already labels the replacement implementation Phase 6A/6B; the milestones below follow the requested **Phase 4** product roadmap and are forward-looking UX work, not claims that replacement support is absent.

| Milestone | User problem and proposed experience | Reuse / changes | Dependencies and correctness | Acceptance criteria, verification, complexity |
| --- | --- | --- | --- | --- |
| **4B — Readiness, vacancies and declines** *(recommended first; Small–Medium)* | Leaders need to see whether a period is ready and why each position is open. Add an empty/declined split to the existing summary and one grid filter/jump for open and declined slots. Pending responses remain separately identified. | Reuse `computeOccurrenceFill`, current response records, requirement model, grid cell renderers, and derived declined-slot selector. Frontend only unless a precise current response projection is missing; do not add persisted vacancy state or a dashboard. | Preserve virtual/loading states, optional slots, grouped services, SSE response updates, schedule identity and desktop density. Declined stays open; pending remains assigned; no requirements means no progress meter. | Covers empty/declined/pending/accepted and all layouts; filter resets safely on period/layout changes; counts track optimistic edits and remote responses. Focused utility/component tests plus one isolated browser fixture with grid screenshot at desktop and tablet widths. **Small–Medium.** |
| **4C — Replacement candidate and invitation preparation** *(Medium)* | Leaders need enough context to choose a suitable person and channel without treating advice as a guarantee. Clarify hard schedule eligibility vs advisory workload/preference, and show current email/SMS readiness when the existing authoritative checks can provide it. | Reuse Auto-fill/manual picker logic, recommendation context, invitation preparation and preview APIs; likely a focused server-preparation/read projection if channel facts are not already exposed. No automated ranking or new message path. | Unknown availability remains unknown. Server remains authoritative for consent, contact, membership, qualification, conflicts and current vacancy immediately before send. Channel readiness is not a promise of delivery. | Candidate details explain qualification and warnings; unavailable/unknown channel reasons appear before explicit send confirmation where feasible; stale candidate/vacancy still fails closed. Focused client and server handler tests for both channels and stale state; isolated candidate/invitation browser fixture. **Medium.** |
| **4D — Invitation resolution and leader follow-up** *(Small–Medium)* | Leaders with several invitations need a direct route from the affected position to current response/delivery history. Add a contextual link/open-focus action from the existing attention row to the existing message-center invitation entry. | Reuse notification intents, durable operation status, schedule message history and history refresh/pagination. No new ledger, worker, dashboard or duplicate mutable status store. | Preserve vacancy claims/generation checks, provider idempotency, uncertain-delivery holds, lazy expiry semantics, close behavior, and permission checks. Missing/capped history must say unknown/incomplete and cannot authorize a competing invitation. | Each active decline links to its current invitation/history; pending, accepted, declined, expired, canceled, failed/uncertain and stale states remain distinct; old async history cannot attach to a different schedule. Focused history/interaction tests and browser check through the deferred drawer. **Small–Medium.** |

**Optional after 4B:** Test whether leaders need a saved-work resume cue for Draft schedules in the schedule browser. Existing browsing already filters/searches team, status and date; only pursue this if interviews or observed weekly use show that the current schedule selection loses unfinished work.

## Product decisions for owner review

**Phase 4C resolution (current product-owner request supplied 2026-12-17):** Leaders may see separate email and SMS channel readiness with concise missing-contact, consent, channel-configuration, provider-configuration, unknown, and not-yet-checked states before preparing an invitation. The bounded candidate review keeps assignment eligibility separate from channel eligibility, leaves unknown availability unknown, and preserves manual assignment when channel options are unavailable. The current request authorizes a small review-only candidate group and a server-side projection for at most five candidates. See the [Phase 4C implementation record](testing/phase-4c-replacement-candidate-selection-and-invitation-preparation.md).

These choices affect the user-visible workflow and are not settled by current code:

1. **Readiness language:** Should “ready” mean every required position has an assignee, every assignment has accepted, or a staffing state that allows pending responses? Recommendation: keep the established distinction—staffed/open counts exclude declines, pending remains staffed, and accepted is separately visible. Avoid a binary Ready label until its meaning is approved.
2. **Grid filter scope:** Should “Needs attention” include only empty/declined positions, or also pending responses and availability conflicts? Recommendation: open/declined by default, with response/conflict filters separate so “attention” does not imply a pending volunteer has failed to respond.
3. **Candidate channel details — resolved for Phase 4C:** The current request authorizes concise email/SMS eligibility reasons and a bounded review-only group for scheduling constraints. Raw contact values remain private; final checks stay in the existing server preparation and dispatch path.
4. **Phase 4D depth:** Is a direct link to existing invitation history sufficient, or do leaders need a compact current-response summary in the grid? Recommendation: start with a contextual link and observe use before duplicating statuses.

## Production release verification item

**Outstanding; not exercised by this audit:** Before production activation of the Phase 7A assignment notification changes, verify the legacy assignment-generation dual-channel compatibility case against the intended deployed configuration and exact accepted-receipt evidence. Confirm that an accepted email/SMS handoff applies only to the same authorized publication operation, channel selection, assignment generation and opposite initial-notification purpose; legacy rows with no generation metadata must use only the documented exact-receipt compatibility path, and ambiguous evidence must fail closed. This is a release verification item only; Phase 3C/7A implementation is not reopened here. See the [Phase 3C.3 cross-channel reservation record](team-schedule-change-delivery-phase-3c3.md#L68) and [Phase 7A.3B compatibility evidence](testing/phase7a3b-automated-assignment-reminder-sms.md#L20).

## Recommendation

The earlier recommendation to begin with **Phase 4B** predates the current Phase 4C request. Phase 4C is implemented and documented in the linked review record. The next product-owner review is Phase 4D: confirm the candidate grouping and invitation-readiness wording, then decide the invitation resolution and leader follow-up scope before implementation.
