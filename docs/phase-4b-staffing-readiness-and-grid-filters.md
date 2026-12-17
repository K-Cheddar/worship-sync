# Phase 4B: Staffing readiness and schedule grid filters

## Before

The scheduling workspace showed filled, required, and open totals, but leaders had to inspect individual services to distinguish unassigned positions from declines and pending responses. The standard grid, transposed grid, and service board had no shared assignment-status filter.

## After

The existing staffing summary shows required positions filled/open and the primary assignment breakdown: unassigned, declined, awaiting response, and accepted. Actionable counts select the same status filter as the compact toolbar control. The filter highlights matching cells in the standard and transposed grids while retaining surrounding schedule context, and filters service-board cards to matching assignment groups.

## Counting and filter semantics

- Required totals use only the saved baseline staffing requirements for each occurrence. Enabled optional positions remain visible and editable but do not increase required, filled, or open totals.
- An unassigned required primary position is unassigned and open. A declined primary assignment remains attached to its current volunteer and counts as open. An awaiting response remains staffed. An accepted primary remains staffed. Shadow and reverse-shadow helper assignments do not satisfy a primary staffing requirement. The schedule cell schema has no separate training-assignment kind; a primary assignment counts as primary even when its holder has an In training qualification status.
- Summary totals aggregate the existing occurrence model, including grouped services. If staffing has not started, the workspace retains the existing lifecycle summary. If no positions are required, it retains the existing no-requirements presentation.
- **Open positions** matches required unassigned or declined positions. The individual Unassigned, Declined, Awaiting response, and Accepted filters also match required positions only, keeping each filter aligned with the summary breakdown. Optional positions remain visible under All assignments.
- All assignments is the default. The filter stays selected across layout changes and clears when church/team/period/saved-schedule context changes. It is render-only and is not persisted to Firestore.

## Layout and interaction behavior

- Standard and transposed grids keep all headers, rows, dates, and service context. Matching cells receive a cyan inset outline and tint; nonmatching cells are dimmed but remain legible and available to existing editing flows.
- The service board omits cards without a matching assignment, expands filtered cards to show matching rows, and has a compact empty state. Existing card grouping and service context remain intact.
- The filled/open total and status counts select Open, Unassigned, Declined, Awaiting response, or Accepted. The toolbar presents the active choice and All assignments provides the clear action.
- The decline-specific Needs attention section, replacement recommendations, invitation history, assignment picker, optimistic assignment edits, publishing and notification flows are unchanged. A declined volunteer stays visible until an existing authorized assignment or replacement action resolves the slot.
- Desktop filter controls follow the existing 32px control pattern. On tablet and mobile the filter uses a 44px target. The grid retains its own horizontal scroll area; the service board remains the mobile card layout.

## Regression coverage

Staffing calculation and component coverage is in:

- `client/src/pages/Teams/schedule/scheduleRequirements.test.ts`
- `client/src/pages/Teams/schedule/ScheduleStaffingSummary.test.tsx`
- `client/src/pages/Teams/schedule/ScheduleWorkspaceToolbar.test.tsx`
- `client/src/pages/Teams/schedule/ScheduleGridCell.test.tsx`
- `client/src/pages/Teams/schedule/ScheduleBoardCell.test.tsx`
- `client/src/pages/Teams/schedule/ScheduleBoardView.test.tsx`
- `client/src/pages/Teams/schedule/useScheduleAssignmentFilter.test.tsx`
- `client/src/pages/Teams/TeamsAndServices.test.tsx` (ScheduleTab summary and live SSE filter update)

The isolated browser fixture mounts the real toolbar, summary, assignment cells, board, calculation helpers, and filter-state hook. Its controlled local state simulates assignment editing and remote response events without opening the authenticated application or connecting to Firestore.

Browser command: `cd client && npm run test:e2e:schedule-staffing-filters`.

Result: **PASS**. Chromium verified summary counts; all six filter options and clearing; summary actions; standard and transposed cell highlighting; optional-position semantics; board filtering and empty results; assigning, replacing, and removing volunteers while filtered; remote decline and acceptance; read-only cells; keyboard menu navigation; context and layout changes; and 390px, 768px, and 1280px viewports. The actual `ScheduleTab` SSE integration test also changes the response from declined to accepted while filters are active and confirms the matched cells update.

At 1280px the filter control remained within the 32px desktop pattern. At 768px the page stayed 768px wide while the 1201px grid scrolled inside its 743px container. At 390px the document stayed 390px wide, the board stayed within its 373px scroll container, and the filter target measured 44px tall. Representative screenshots:

![All assignments in the standard grid at 1280px](images/phase-4b-workspace-all-1280.png)

![Open positions highlighted in the standard grid at 1280px](images/phase-4b-workspace-open-1280.png)

![Open positions in the transposed grid at 768px](images/phase-4b-transposed-open-768.png)

![Open positions on the mobile service board at 390px](images/phase-4b-service-board-open-390.png)

## Verification

- Focused scheduling tests: **PASS**, 7 suites and 104 tests. Command: `npm test -- --runInBand --runTestsByPath src/pages/Teams/schedule/scheduleRequirements.test.ts src/pages/Teams/schedule/ScheduleStaffingSummary.test.tsx src/pages/Teams/schedule/ScheduleWorkspaceToolbar.test.tsx src/pages/Teams/schedule/ScheduleGridCell.test.tsx src/pages/Teams/schedule/ScheduleBoardCell.test.tsx src/pages/Teams/schedule/ScheduleBoardView.test.tsx src/pages/Teams/schedule/useScheduleAssignmentFilter.test.tsx`.
- Full scheduling directory: **PASS**, 51 suites and 578 tests. Command: `npm test -- --runInBand src/pages/Teams/schedule`.
- Teams and Services integration file: **PASS**, 1 suite and 149 tests. The full file passed after updating the required-slot and Unassigned expectations. The added live filter/SSE assertions then passed in a focused run: `npm test -- --runInBand --runTestsByPath src/pages/Teams/TeamsAndServices.test.tsx --testNamePattern="updates staffing totals from an incoming schedule SSE event" --silent` (1 passed, 148 skipped).
- Client type-check: **PASS**, `npm run type-check`.
- Client lint: **PASS**, `npm run lint`.
- Production client build: **PASS**, `npm run build`. Vite reported a dynamic/static `songV2Writer` import advisory and standard large-chunk size warnings; the build completed.
- Scheduling workspace browser fixture: **PASS**, `npm run test:e2e:schedule-staffing-filters`.
- `git diff --check`: **PASS**.

The client Jest suites are included in `.github/workflows/checks.yml`'s sharded Jest run. The new browser fixture is a direct npm script and is not selected by the current CI browser workflow or root E2E aggregate. GitHub Actions was not run for this change.

## Targeted code review

**Scope:** Workflow review of the changed schedule-summary, toolbar, filter derivation, standard/transposed cell, service-board, and schedule-context paths. The production entry is `TeamsAndServices` → `ScheduleTab`; shared totals also feed the existing fill badges and publication-review count. A search found `computeOccurrenceFill` has no other production caller. Filtering remains render-only; assignment persistence, response transactions, publication, and notifications are unchanged.

**Findings by severity:** Critical: None. High: None. Medium: None. Low: None remaining. Review found that optional slots could match individual status filters while remaining absent from their summary counts. The filter helper now scopes all status filters to required positions; optional slots remain visible under All assignments. Unit, browser, and ScheduleTab integration coverage verifies the counts and filters use the same scope.

**Product authorization:** Authorized by this Phase 4B request and the confirmed Team Scheduling feature contract. No new assignment writes, message sends, publication actions, persisted filter settings, APIs, or collections were introduced.

**Open assumptions and limitations:** The persisted schedule cell shape has only a primary holder and shadow/reverse-shadow helpers; it has no distinct training-assignment kind. Shadow-only helpers do not satisfy primary staffing. A volunteer whose qualification status is In training still counts when they are recorded as the primary holder. If the product intends qualification status to make a primary position unfilled, that requires an explicit decision about qualification semantics and a supported assignment distinction.

**Production context:** The authenticated shell and Firestore were not opened. The requested allowed fallback was used: real workspace components were mounted in an isolated browser fixture, and the actual ScheduleTab path was exercised through its integration test harness, including an SSE event. Browser fixture mutations and responses use controlled local state, so this is not an end-to-end Firestore or production-readiness check.

| Changed production path | Relevant siblings and legacy consumers | Main failure and compatibility scenarios | Exact command, result, CI inclusion, and runtime | Status |
| --- | --- | --- | --- | --- |
| `scheduleRequirements.ts` → `ScheduleTab` summary/fill metrics | `ScheduleFillBadge` and publication review counts consume the same required/filled totals; saved optional position slots remain in the schedule | Decline stays open with original holder; pending and accepted stay filled; stale-holder response is ignored; optional slots do not inflate required totals; grouped occurrences aggregate once | `npm test -- --runInBand src/pages/Teams/schedule` (51 suites/578 pass) and `npm test -- --runInBand --runTestsByPath src/pages/Teams/TeamsAndServices.test.tsx --silent` (149 pass). Jest is included in the checks workflow; jsdom with the actual TeamsAndServices/ScheduleTab harness. | Pass |
| Shared toolbar, standard/transposed cells, service board, and scoped filter state | Existing grid cell picker and board assignment handlers remain authoritative; all layouts use `ScheduleTab`-derived cell props | Each status, clear, zero matches, read-only edit state, layout switch, schedule/period switch, assignment fill/removal, declined replacement, remote decline/accept | Focused 7-suite command above (104 pass); browser script above (pass at 390/768/1280px; direct local Chromium fixture, not selected by current CI browser workflow). ScheduleTab SSE filter assertions also passed in a targeted run (1 pass/148 skipped). | Pass |

**Comparison coverage:** Entire change set inspected. Tests inspected include `scheduleRequirements.test.ts`, `ScheduleStaffingSummary.test.tsx`, `ScheduleWorkspaceToolbar.test.tsx`, `ScheduleGridCell.test.tsx`, `ScheduleBoardCell.test.tsx`, `ScheduleBoardView.test.tsx`, `useScheduleAssignmentFilter.test.tsx`, `TeamsAndServices.test.tsx`, and the browser fixture assertions. The focused and full test results above were executed. No CI workflow run was performed.

**Cross-boundary review:** Persistence, notification, publication, authorization, and contract round trips are not applicable because Phase 4B changes no write or server path. Identity switching was reviewed and tested: filter state immediately derives All when church/team/period/saved-schedule scope changes, then clears stored state. Unmount and retry review is not applicable to the synchronous render-only filter.

**Pattern and learning opportunities:** The shared schedule requirements helpers now define the status classification used by the summary, filter options, grid, and board. This keeps optional-slot scope and stale-response handling consistent across views. The isolated browser fixture gives this UI workflow repeatable viewport and interaction coverage without relying on authenticated app state.

**Review checklist:** Cross-boundary review: Not applicable (no persisted mutation or async workflow); sibling-pattern search: Yes; legacy/persisted-state compatibility: Yes (saved `additionalPositionSlots` remain enabled and visible); identity-switch test: Yes; unmount/lifetime: Not applicable (synchronous local state); contract round trip: Not applicable (no write format changes); validate/use security boundary: Not applicable (no server/API path); retry-state authority: Not applicable (no retry path); owner-retirement handoff: Not applicable (no async operation); external side-effect adoption/compensation: Not applicable (no notification/provider call); authorization/data projection: Not applicable (no data access change); production entry/runtime/test composition: Yes, through the existing ScheduleTab integration harness and documented local fixture.

**Final readiness:** Ready for product-owner review within the Phase 4B frontend implementation scope. This is not a deployment or production-readiness assessment.

## Known limitations

The browser check uses real scheduling workspace components in an isolated local fixture, not the authenticated production shell. Assignment mutations, remote response changes, read-only state, and schedule-context changes are controlled by the fixture; it does not verify actual Firestore synchronization or send notifications. The current schedule cell schema cannot distinguish a training assignment from a primary assignment; excluding an In training volunteer from the primary fill count would require a product decision about qualification semantics and a supported assignment distinction. No backend, persistence, publication, notification, or replacement architecture changes are part of Phase 4B.
