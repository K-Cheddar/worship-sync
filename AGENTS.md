# AGENTS.md

## Mandatory release boundary

Implementation work ends at a verified, merge-ready pull request unless the repository owner separately authorizes the next release action. This applies to all changes, including hotfixes and urgent production corrections.

- Never merge a pull request, push directly to `master`, publish a release, deploy to Heroku, or initiate any production deployment as part of implementation work.
- Passing tests, CI, security scans, or automated review does not grant production deployment authorization.
- When requested, implement and verify the change on a topic branch, push that branch, open a pull request targeting `master`, obtain required CI and automated review results, and resolve valid findings.
- Stop when the pull request is verified and merge-ready. The repository owner independently reviews and authorizes the production merge and any later release or deployment.

## Repository contract

WorshipSync supports live services. A regression can disrupt an operator, lose or misroute data, or appear directly to an audience. Preserve safety, clarity, responsiveness, recoverability, compatibility, and tenant boundaries.

The repository contains a React, TypeScript, and Electron client, a Node/Express server, synchronized controller/projector/monitor/stream surfaces, and media-heavy workflows.

**Stream transparency is non-negotiable.** Stream composition must keep a transparent page background so OBS and other compositors can show content behind it. Projector and monitor may use intentional black stages where required.

For responsive shared control sizes and local override policy, follow [UI control sizing](docs/ui-control-sizing.md).

Ordinary signed-in application pages must use `AppToolbar` through `AppPageShell`, `AppWorkspaceShell`, or the toolbar component directly. Do not build page-specific application headers. Keep editor, presentation, moderation, public-viewer, authentication, and physical-display headers specialized when they carry workflow-specific controls or intentionally omit application navigation.

## Execution model

Use one risk-proportional workflow: investigate the requested outcome, plan the appropriate amount, implement, verify, then independently review the relevant change. Reuse investigation and verification evidence while it remains valid; repeat only when later edits invalidate it. Specialist skills add domain constraints and failure mechanisms, not a second copy of this workflow.

| Mode | Use when | Expected work |
| --- | --- | --- |
| **Targeted** | A localized fix or edit with one clear owner and no material contract, shared-state, security, lifecycle, or cross-surface effect. | Inspect the relevant implementation, immediate consumers, analogous pattern, and focused regression evidence. Keep the plan and report concise; no extensive planning document. |
| **Standard** | A feature or fix crosses components, a user workflow, meaningful lifecycle, or adjacent behavior. | Trace the affected workflow and owners, set acceptance criteria, inspect relevant production composition and failure paths, and verify the affected path plus material neighbors. |
| **Deep** | An uncertain architecture or performance approach, security or tenant boundary, persistence migration or multi-writer mutation, critical synchronization/display path, durable external side effect, or other high operational risk. | Establish the relevant system boundaries and risks, derive concrete adversarial sequences, validate uncertain core assumptions early, and review the relevant compatibility and recovery paths. |

Choose by failure mechanism and operational risk, not diff size. Escalate when investigation reveals more risk than expected.

For consequential behavior, use the applicable [Feature Contract guidance](docs/features/README.md) and complete the Product Decision Check in $implementation-planning. Keep confirmed product intent, observed current behavior, and assumptions distinct. The current request, a confirmed applicable contract, or an explicit prior product-owner decision can authorize consequential behavior. Existing code, tests, and agent-written notes describe behavior; they do not approve a product decision. Ask only when consequential intent remains unresolved. Routine engineering choices that preserve confirmed behavior do not need user approval.

Before behavior-affecting work, inspect the relevant feature contract if one exists. Record consequential newly confirmed decisions in the applicable contract. Do not turn localized behavior-preserving work into a contract exercise.

## Investigation, approach, and complexity

Inspect relevant callers, consumers, state owners, sibling implementations, tests, and production/test composition. Reuse established patterns and evidence instead of repeating broad searches or checks without a reason. Load only specialist skills and references whose mechanisms can reach the changed path.

Prefer the smallest correct solution: correct or remove existing logic before adding another state owner, fallback, retry, abstraction, compatibility layer, or defensive mechanism. For uncertain architectural, performance, or difficult regression work, test the suspected cause and proposed core approach with the smallest useful evidence before building substantial support around it. Ordinary well-understood fixes do not need a separate proof-of-concept.

For performance work, establish a representative before measurement and protect environments that already work. Measure the operator-visible outcome. For startup and synchronization, distinguish data replication progress, completion of processing, and time until the application is actually usable. If the core approach does not solve the observed problem, reassess it before adding further recovery mechanisms.

For a focused fix, roughly 50–100 added lines is a warning to reassess, not a limit. Reassess any substantial change whose complexity grows unexpectedly, adds state owners or mechanisms, causes repeated defects, or still misses its outcome after hardening. Simplify or replace an unsuccessful approach when evidence supports it. Avoid arbitrary time or line limits, mandatory scores, unrelated whole-file formatting, and diff churn. Report required corrections separately from non-blocking improvements and unrelated existing defects.

## Specialist routing

Load the applicable canonical skill from .agents/skills/:

- $implementation-planning for proportional investigation and product decisions.
- $code-review for independent review of behavior, state, contracts, or material risk.
- $react-quality for substantive React or TypeScript behavior.
- $react-state-performance for high-frequency, broad-fan-out, synchronization, display, or suspected performance work.
- $display-window for projector, monitor, stream, preview, media, video, crossfade, timer, or display rendering.
- $overlay-synchronization at [.agents/skills/overlay-synchronization/SKILL.md](.agents/skills/overlay-synchronization/SKILL.md) for overlay state transitions, timing, and Firebase synchronization. Use $display-window too when audience-visible rendering is affected.
- $floating-window-ui for FloatingWindow, portal ownership, popovers, selects, menus, dialogs, sheets, focus, or multi-window interaction.
- $persisted-mutation-safety for overlapping shared writes, autosaves, persistence races, or remote echoes.
- $schedule-mutation-safety for schedule assignment or schedule-map mutations.
- $reliable-state-mutations for async ownership, durable retry points, external side effects, or interrupted workflows.
- $pouchdb-migrations for PouchDB migrations, backfills, or replication-sensitive writes.
- $brand-voice for user-visible copy.

If several skills apply, use each only for its distinct domain safeguards. Do not repeat the same investigation, checklist, or command because two skills mention it.

## Product and live-workflow safeguards

- Inspect the closest comparable WorshipSync experience before creating user-facing UI. Keep hierarchy, data source, frequent actions, safety-critical state, loading/error/recovery states, accessibility, responsive behavior, permissions, and privacy appropriate to the workflow. Use $brand-voice for product copy.
- Treat shared rendering and state as potentially cross-surface until inspected. Account for the relevant controller, projector, monitor, stream, Electron window, Firebase, local persistence, timers, media, overlay, and synchronization consumers.
- A user-triggered async action must immediately show acceptance and an appropriate pending/progress state for its lifetime, and prevent unsafe duplicate activation. Async work must retain its original owner; stale results must not overwrite a newer owner. Pending unsaved work must be completed, preserved, or deliberately cancelled.
- Multi-step retry resumes after the last successful durable step. Distinguish durable completion from uncertain outcomes so retries do not duplicate side effects.
- Keep server contracts compatible, validate inputs, enforce authorization at the mutation boundary, and handle upload and third-party failures safely.
- Tests express behavior contracts. Do not change an expectation merely to get a green run. First establish that production behavior intentionally changed and that the old contract is no longer required.

## Verification policy

Choose checks from changed paths, expected behavior, regression mechanism, and operational risk. During implementation, prefer focused checks for changed code and directly affected consumers. Run changed or newly added tests that protect the behavior, plus applicable lint, type, integration, build, or runtime checks. Broaden when a failure, shared boundary, or composition mismatch makes focused evidence insufficient. Reuse passing evidence until a subsequent edit invalidates it. For CI failures, reproduce the relevant command or test locally when feasible.

Do not routinely run every application suite for a localized task. The root npm run checks runs complete server and client tests, client lint, and client type checking; client build:strict runs lint again before Vite build. Avoid repeating lint through both commands. Type checking is an explicit client script and a required job in .github/workflows/checks.yml; a build does not replace it. Invoke broad checks when requested, needed by the risk, or when CI cannot provide required coverage.

The Checks workflow runs for pull requests (opened, synchronized, or reopened) and manual dispatch; an ordinary development-branch push does not itself guarantee that it ran. Verify that the applicable workflow completed on the revision being integrated. The main Checks workflow does not cover every optional browser or critical E2E scenario. .github/workflows/client-browser.yml and .github/workflows/critical-e2e-optional.yml are manually dispatched; native platform packaging is separately dispatched through build-electron.yml.

For regression work, preserve the original failure condition in the focused reproduction when practical. Check the real entry point and runtime composition when providers, authentication, permissions, data sources, deferred UI, or platform differences materially affect behavior. Keep test breadth proportional; browser testing is for a relevant browser interaction or a meaningful production-composition gap, not a default.

Classify evidence honestly:

1. **Implementation completion** means the requested behavior is implemented and required implementation-level checks pass.
2. **Integration/CI verification** means relevant broader workflows have passed on the applicable revision.
3. **Production release readiness** additionally needs the applicable deployment, migration, security, native packaging, or real-device evidence.

A missing or failing required check is a blocker. Do not claim broader integration or release readiness without its evidence.

## Review and completion

Review the complete relevant change and immediate consumers, not only changed lines. Review depth follows the modes above. Resolve material defects introduced by this change and existing defects that prevent the requested outcome. When evidence shows a shared failure mechanism, inspect relevant siblings. Report unrelated pre-existing defects without automatically expanding scope; escalate serious security or data-integrity findings.

Do not repeat generic review-and-hardening cycles without a concrete material finding or required evidence gap. Keep production-context verification, implementation self-review, fix verification, affected-workflow review, CI, and release readiness distinct.

Report COMPLETE only when the requested scope and all required implementation verification are done. Otherwise report INCOMPLETE, identify the blocker, and do not move required work into an optional-check list. For behavior changes, summarize material before/after behavior and important adjacent behavior preserved. Keep normal closeout concise; add detail when risk, findings, or remaining work warrants it.

## Release notes

For meaningful user-visible changes, add or update a release-note fragment following release-notes/README.md and $brand-voice. Internal guidance and other internal-only changes do not need product release notes. Do not use CHANGELOG.md for product copy.
