# AGENTS.md

## Mandatory release boundary

Implementation work ends at a verified, merge-ready pull request unless the repository owner separately authorizes the next release action. This applies to all changes, including hotfixes and urgent production corrections.

- Never merge a pull request, push directly to `master`, publish a release, deploy to Heroku, or initiate any production deployment as part of implementation work.
- Passing tests, CI, security scans, or automated review does not grant production deployment authorization.
- When requested, implement and verify the change on a topic branch, push that branch, open a pull request targeting `master`, obtain required CI and automated review results, and resolve valid findings.
- Stop when the pull request is verified and merge-ready. The repository owner independently reviews and authorizes the production merge and any later release or deployment.

## Repository contract

WorshipSync supports a critical live workflow. Regressions can disrupt a service, confuse an operator under time pressure, or be immediately visible to an audience. Treat every change as live-event software: prioritize safety, clarity, responsiveness, and recovery.

WorshipSync includes:

- A React + TypeScript + Electron client in `client/`
- A Node/Express server at the repository root
- Real-time synchronization across controller, projector, monitor, and stream surfaces
- Media-heavy workflows including video playback, overlays, timers, and multi-window behavior

### Critical invariant: stream transparency

The stream output must always have a transparent background. Do not introduce opaque black or other solid page backgrounds behind stream composition; OBS, browser captures, and other compositors must be able to show content behind it. Projector and monitor may use intentional black stages or bars where product behavior requires them.

## Required workflow

For substantive work—anything affecting behavior, data, contracts, shared rendering, live-operation paths, or more than a localized mechanical edit:

1. Use `$implementation-planning` before editing.
2. Investigate the repository and analogous implementations before designing a solution.
3. Use the relevant specialist skills.
4. Implement the smallest correct solution.
5. Run verification proportional to operational risk.
6. Use `$code-review` for rigorous final review.

The canonical repository skills are in `.agents/skills/`. Skills own detailed procedures; do not copy their detailed rules back into this file. Follow `.agents/engineering-guidance.md` when deciding whether a lesson belongs in enforcement, a skill, or this repository contract.

### Skill routing

- `$react-quality`: substantive React or TypeScript implementation and review.
- `$react-state-performance`: high-frequency, broad-fan-out, synchronized, preview, media, or suspected performance work.
- `$display-window`: projector, monitor, stream, preview, crossfade, media, video, overlay, timer, or display-layer work.
- `$floating-window-ui`: FloatingWindow descendants, owner-aware overlay portals, popovers, selects, menus, dialogs, sheets, context menus, and related lifecycle or focus behavior.
- `/overlay`: overlay state-machine, timing, and Firebase synchronization work.
- `$persisted-mutation-safety` and `$schedule-mutation-safety`: overlapping persisted writes and schedule mutations.
- `$reliable-state-mutations`: async ownership boundaries, durable retry points, and interrupted stateful workflows.
- `$brand-voice`: user-visible copy.

### Assumptions and decisions

Research the repository first; do not ask about routine implementation details that code and existing patterns can answer. Clarify rather than guess when an unresolved decision could materially affect UX, architecture or data ownership, persisted or synchronized shapes, public contracts, backward compatibility, permissions or security, destructive behavior, or scope. Do not silently make consequential product or architecture decisions.

Before behavior-affecting work, read the applicable [Feature Contract](docs/features/README.md) and complete the Product Decision Check in `$implementation-planning`. A consequential behavior is authorized by the current request, a confirmed applicable contract, or an explicit previous product-owner decision. Record consequential decisions in the affected contract. Existing code, tests, and agent-authored notes are evidence about implementation, not approval. If intent remains unresolved, pause only the dependent behavior change, ask with concrete options and tradeoffs, and continue independent authorized work. `$code-review` must block an unapproved product behavior change.

### Before and after behavior

For substantive work, establish before coding and repeat in the handoff:

- Before behavior
- After behavior
- Behavior intentionally unchanged

Cover material UX, contracts, API/network work, persistence and synchronization, Electron/IPC, timing, failures, security, and resource behavior. `$implementation-planning` owns the detailed method. For a behavior-preserving refactor, say so explicitly.

## Prefer the smallest correct solution

Solve the actual problem with the least complexity necessary. Before adding code, consider whether the issue is better addressed by correcting existing logic, removing obsolete logic, consolidating duplicated behavior, deriving state, eliminating competing sources of truth, or simplifying control flow.

Prefer a local correction over a new subsystem; existing state over another source of truth; derived state over synchronized duplicate state; existing components and patterns over parallel implementations; removal over a workaround; and straightforward logic over generalized machinery.

Do not add abstractions, managers, services, hooks, compatibility layers, fallback systems, configuration, extension points, or defensive machinery solely for hypothetical future needs. Introduce an abstraction only when it reduces existing complexity, meaningful duplication, or risk. A small amount of clear duplication is preferable to a premature generalized abstraction.

Keep the change surface narrow. Do not refactor, reorganize, rename, or modernize unrelated code opportunistically unless it is necessary to solve the requested problem or materially reduces the risk or complexity of the required implementation.

### Large localized fixes are a warning signal

For a focused bug or small improvement, roughly 50–100 added lines is a warning threshold, not a hard limit. If the change grows beyond that, explicitly reassess the root cause, code that can be removed or simplified, additional sources of truth, unrequested scope, and premature generalization. If substantial complexity is genuinely necessary, explain why.

Before handoff on a focused fix, be able to explain the root cause, the smallest viable fix considered, code removed or simplified, new complexity introduced, and why any substantial additional complexity was necessary.

## Product and live-workflow safety

Functional correctness alone does not make a user-facing feature complete. Inspect the closest comparable WorshipSync experience before creating UI. Prefer reuse, then composition, then a deliberate variant, and only then a new pattern. When matching an experience, reuse its canonical data source or model as well as its renderer.

Avoid unnecessary page chrome, nested cards, duplicate headers, toolbars, shortcuts, and parallel UI patterns. Live operator interfaces should prioritize clarity, frequent actions, visible safety-critical state, and minimal visual noise. Account for relevant loading, empty, error, interrupted, responsive, permission, and privacy states. Perform a user-perspective acceptance review before reporting user-facing work complete.

Treat shared rendering or state as high risk until demonstrated otherwise. Small changes can affect controller previews, projector, monitor, stream, Electron windows, Firebase synchronization, local persistence, timers, media, overlays, and multi-window behavior. Preserve responsiveness: avoid UI stalls, flicker, dropped frames, delayed input, excessive writes, and cross-window inconsistency.

For stream, preserve transparency and use `$display-window` and `/overlay` for display or overlay work. Do not assume a local fix is isolated from other surfaces or replicas.

## Engineering expectations

Use existing architectural patterns unless there is a clear, evidence-based reason to improve them. Keep public data shapes stable unless an intentional migration changes them; preserve backward compatibility for persisted and synchronized data where feasible. Keep state ownership and synchronization boundaries explicit. New async behavior must be cancellation-safe or interruption-safe where relevant. Prefer graceful degradation for optional integrations.

**Async UI rule:** Any user-triggered asynchronous operation must immediately communicate that the action was accepted, expose an appropriate pending/progress state for the lifetime of the operation, and prevent unsafe duplicate activation. A click followed by an unexplained pause is a UX bug.

When async work can outlive the entity, route, item, plan, session, or controller that started it, capture the required identity and state with the work item and treat identity changes as boundaries. Stale results may be ignored, but pending unsaved work must be deliberately completed, preserved, or cancelled; test realistic resets, including counters or versions returning to zero.

For multi-step operations, retries resume after the last successfully completed durable step. Distinguish completed durable mutations from later failed work so a retry does not duplicate an earlier side effect.

Use clear names, focused units, straightforward control flow, and comments only when they clarify a non-obvious invariant. Avoid hidden coupling between UI, remote, persisted, derived, and render-only state. For client details—including TypeScript, component, state, testing, and accessibility conventions—use `$react-quality`.

Server changes must preserve client compatibility, validate input, handle errors safely, and account for upload and third-party failure modes without silently changing response shapes.

## Tests and verification

Tests represent behavior contracts. Do not rewrite an existing expectation merely to make the suite green. Before changing one, establish that:

1. Production behavior intentionally changed.
2. The old expectation no longer represents the desired contract.
3. Compatibility, security, operator workflow, and other consumers do not still require the old behavior.

If that cannot be established, fix the implementation or clarify the intended behavior instead of weakening the test. Use focused tests for changed logic and risk-appropriate validation for live display, media, overlay, timer, synchronization, and persistence changes. State verification gaps plainly.

### Test execution strategy

During implementation and normal agent verification, prefer focused tests for changed source files, changed behavior, directly affected consumers, and likely regression surfaces. For client changes, use Jest related-test selection such as `--findRelatedTests` where appropriate. Always run directly modified or newly added test files.

Broaden verification when a change affects shared or cross-cutting behavior, including global or shared state, shared utilities, authentication or permissions, persistence, synchronization, display rendering, media, overlays, timers, Electron or window behavior, and common data contracts. If a focused test fails or reveals unexpected behavior, expand verification before handoff.

Do not routinely run the full `npm run checks`, the complete client Jest suite, or the complete server test suite during normal Codex implementation work. GitHub CI remains responsible for exhaustive repository-wide verification. A full local suite is appropriate when the user asks for full verification, focused testing is inadequate for a sufficiently cross-cutting change, focused tests reveal suspicious behavior that needs broader investigation, or CI is unavailable and complete verification is necessary.

For production-context-sensitive behavior, verify the actual entry point and runtime composition, including relevant providers, authentication/permissions, data sources, and platform differences; compare these with test wrappers, mocks, and fixtures. For interactive functionality, include deferred UI mounted only after click/open/select/navigation. When a composition mismatch creates meaningful risk, require representative integration-level coverage through the real entry point or a faithful wrapper. Regression tests should reproduce the original failure condition when practical. Keep coverage proportional; a browser test or full suite is not a default.

In the existing `Verified (required)` completion section, report the exact focused tests and checks actually run, plus the production context checked or why it is not applicable. Do not imply that the full suite passed unless it was run. A required production-context check that is missing, failing, or unperformed makes implementation status `INCOMPLETE`, not `COMPLETE`.

Async and stateful regression tests must exercise interruption boundaries, including identity or route changes during pending work, durable success followed by later failure and retry, live events during loading, and stale responses after newer state is active. Reproduce the production transition and meaningful values; convenient test values that remove the failure condition are not valid coverage.

## Completion contract

Before handoff, re-read the request and acceptance criteria; review the complete diff; check callers, consumers, parallel implementations, affected surfaces, edge cases, and failures; and run required risk-appropriate verification.

Never describe work as complete when required implementation or verification remains. `COMPLETE` requires all acceptance criteria implemented, all required affected surfaces addressed, required verification completed successfully, and no known required implementation or verification work remaining. Otherwise report `INCOMPLETE`.

When a failure exposes a reusable pattern, inspect relevant sibling implementations and entry points before treating the defect as isolated.

`Not verified (optional)` may contain only unavailable or additional-confidence checks; it must never hide required verification. If Known follow-ups contains work required by the request, the status is `INCOMPLETE`.

Substantive implementation tasks must end with:

```text
Implementation status: COMPLETE | INCOMPLETE

Before behavior
actual behavior before the change

After behavior
actual behavior after the change

Behavior intentionally unchanged
important adjacent behavior preserved

Implemented
concise list

Verified (required)
exact checks run successfully

Not verified (optional)
additional confidence checks not run; no required verification belongs here

Known follow-ups
None or explicit remaining work
```

## Review standards

Review in this order:

1. Correctness and regressions
2. User experience and operator safety
3. Performance and reliability
4. Security and data integrity
5. Simplicity and maintainability
6. Test coverage and verification quality

Review behavior and failure paths, including loading, empty, error, offline, interrupted, transition, and undo/redo states when relevant. Give extra scrutiny to presentation across all surfaces, overlays, media, Electron/browser differences, Firebase or local persistence, window assignment, timers, and mobile layouts.

When asked to review, provide findings first, ordered by severity, with file references and concise risk explanations; then open questions or assumptions; then a brief summary. If no meaningful issue is found, say so and name residual risk or verification gaps.

A change is ready only when it is correct, low-regression, understandable, responsive enough for live use, consistent with product UX, and adequately verified for its risk. When in doubt, protect the live workflow.

## Brand voice

For labels, buttons, toasts, errors, empty states, onboarding, help text, and other user-facing copy, use `$brand-voice`.

For meaningful user-visible changes, add or update a fragment under `release-notes/` following `release-notes/README.md` and use `$brand-voice`. Internal-only changes do not need release notes. Do not use `CHANGELOG.md` for product copy.
