---
name: code-review
description: Independently review WorshipSync changes for correctness, regression risk, product intent, security, data integrity, and maintainability. Choose targeted, standard, or deep review by failure mechanism and operational risk.
---

# Code Review

Review as if you did not write the implementation. Reuse valid investigation and test evidence, but independently inspect the complete relevant change and production path. A small diff does not make a shared, stateful, security-sensitive, or audience-visible path low risk.

## Choose review depth

### Targeted

Use for a localized change with one clear owner and no material shared-state, contract, security, lifecycle, or cross-surface risk. Inspect the complete relevant diff, immediate caller and consumer, intended behavior, likely sibling pattern, and focused regression evidence. Report a finding only when the path shows a material defect or unresolved requirement. A concise note of scope and checks is enough; do not create a coverage ledger or list unrelated areas.

### Standard

Use when a change crosses components or a user workflow, or affects meaningful lifecycle or adjacent behavior. Trace the affected workflow from entry point through its state owner and consumers. Check relevant loading, empty, error, interruption, retry, compatibility, responsive, and permission paths. Compare production composition with tests where a difference could affect correctness. Record the key affected paths and evidence briefly.

### Deep

Use for uncertain architecture or performance, security and tenant boundaries, persistence migrations or multi-writer mutations, critical synchronization or display, and durable external side effects. Review the relevant cross-boundary ownership, compatibility, authorization, failure, recovery, and production-runtime paths. Independently derive at least one concrete adversarial sequence for each relevant failure mechanism in substantial stateful or security-sensitive work. Record a compact path-to-scenario-to-evidence map for material branches; mark gaps that affect readiness.

Escalate when review reveals a broader boundary or repeated defects. Review depth follows failure mechanisms and operational risk, not requested effort or changed-line count.

## Review method

1. Establish intended behavior from the request, acceptance criteria, applicable confirmed Feature Contract, and relevant skill. Distinguish confirmed product intent, current implementation behavior, draft contract text, and assumptions.
2. Check product authorization for consequential behavior. Ask whether the change alters an operator action, automation, data replacement/preservation/deletion, matching, source of truth, public contract, compatibility, or permission. The request, a confirmed applicable contract, or an explicit prior product-owner decision must authorize it. Current code, tests, and agent-written notes describe behavior but do not approve it. Unapproved consequential behavior is blocking.
3. Inspect the complete relevant diff, then the immediate callers, consumers, state owners, tests, analogous paths, and any relevant sibling writer or reader. Do not stop at changed lines or inspect unrelated code without a mechanism-based reason.
4. Follow the actual production path through normalization, validation, preview/decision, mutation, persistence/publication, visible result, error, and recovery where applicable. When a production/test difference can affect the conclusion, compare providers, auth/permissions, data sources, working directory, module loader/dependencies, initialization, platform, deferred UI, and test wrappers/fixtures.
5. Test expectations are evidence, not proof. Verify that changed tests retain the original failure condition and assert meaningful persisted or user-visible outcomes when practical. Treat an expectation change as a contract change, not cleanup.
6. Apply the relevant specialist guidance and failure references only where their mechanisms reach the change. The skill adds the domain constraints; it does not require repeating the planning investigation or generic verification commands.

## External review workflow and credit control

An external reviewer supplements this independent review; it never substitutes for it. Use this sequence:

1. Finish implementation and focused verification, then review the complete change independently using the depth appropriate to its failure mechanisms.
2. For substantive or high-risk work, prefer a fresh reviewer context or independent review agent when available. Resolve internal findings before considering an external review.
3. For every correction, inspect the production path and verify the original failure condition with code tracing and the appropriate regression evidence. Consolidate all corrections before external review.
4. Before any external request, inspect the target PR's current head SHA, completed reviews, comments, and review/check status. Do not request a review if that same SHA has already been reviewed or a review is pending. Do not claim an external reviewer covered a newer commit unless its recorded reviewed SHA confirms it.
5. Use at most one external review of the consolidated, independently verified change. Greptile is supplementary evidence. Do not trigger it repeatedly during implementation, ask it to confirm individual fixes, or request another review solely to raise a confidence score. Automated review-and-fix loops such as Greploop require explicit repository-owner authorization. Any additional manually triggered paid review also requires explicit repository-owner authorization.

### Greptile trigger configuration

Before changing or relying on Greptile triggers, inspect root `greptile.json`, root and nested `.greptile/config.json` files, and the Greptile dashboard settings. Dashboard settings are not visible in this repository and may enable automatic reviews even when no repository config exists. As inspected on 2026-12-10, this repository has no checked-in Greptile config, so its repository files do not establish whether ordinary PR pushes trigger reviews. PR #472's Greptile summary reports six reviews; the visible re-review requests were explicit `@greptileai` comments.

Greptile supports automatic reviews on PR open, pushes that add commits, and rebases/history-rewriting pushes. The `push` and `rebase` triggers can consume credits during ordinary iteration; legacy `triggerOnUpdates: true` enables all three. To prevent automatic re-reviews, recommend `.greptile/config.json` with `{"autoReview": []}` (or the dashboard's **Automatic reviews: Never**). Manual review commands remain possible and must follow the boundary above. If repository owners instead want one automatic review at PR readiness, `{"autoReview": ["open"]}` omits push and rebase triggers; keep work in draft until internal review and correction verification are complete. Do not change dashboard, account, or billing settings without authorization.

When Greptile does report findings, independently classify each as valid, invalid, or unresolved. Fix legitimate defects, add or update regression evidence that preserves the reported failure condition, then independently verify the correction through code inspection and production-path tracing. Report each correction with exact code references, regression evidence, and the independent verification result. Do not automatically request another Greptile review to confirm individual fixes; report the commit Greptile actually reviewed and keep its result separate from our own findings and verification.

## Route the references by failure mechanism

- Use [cross-boundary review](references/cross-boundary-review.md) for relevant identity, lifetime, persistence/publication, durable retry, compatibility, validate/use, or preview/commit boundaries.
- For substantial stateful or security-sensitive work, complete both passes in [adversarial stateful review](references/adversarial-stateful-review.md): derive scenarios from the workflow before consulting test names, then trace each chosen sequence through enforcing code and its actual evidence. Its media persistence, CSV dependency, and invitation/SMS recovery matrices are conditional references; open only the matrix for a reachable mechanism.
- Use [adversarial review validation](references/adversarial-review-validation.md) when calibrating whether the method tests the actual transition rather than only a happy path or test title.
- For display transitions, media readiness, or stream overlays, use the applicable $display-window and $overlay-synchronization references.
- For PouchDB migration, schedule mutations, floating windows, permissions, or durable provider effects, load the corresponding specialist skill.
- Historical regression scenarios remain available through these references. They are prompts when the same failure mechanism is reachable, not required reading for unrelated work.

For material shared writes, async ownership or retry, schedule mutations, or React lifecycle changes, load and apply the corresponding specialist skill during review; prior familiarity or a related test does not substitute for checking the applicable rule.

## Bound findings and corrective scope

Resolve material defects introduced by the current change and existing defects that prevent the requested outcome. If a finding reveals a shared failure mechanism, inspect the relevant sibling implementations and report the scope of that search. Report unrelated pre-existing defects as follow-ups instead of silently expanding the patch. Escalate serious unrelated security or data-integrity findings for clear owner attention.

Do not begin another generic review-and-hardening cycle without a concrete material finding or a required evidence gap. If an approach repeatedly introduces defects, adds new state owners, or fails after hardening, reassess whether it should be simplified or replaced.

## Evidence and readiness

Keep these scopes distinct:

- **Implementation self-review** checks the diff, direct consumers, and required implementation-level verification before handoff.
- **Fix verification** checks whether a reported defect is corrected under its failure condition.
- **Affected-workflow review** checks the changed workflow and its material adjacent behavior.
- **Production-readiness review** additionally requires applicable integration/CI, deployment, migration, security, native platform, and real-device evidence.

Name only the scope actually reviewed. Do not claim integration or release readiness from focused tests alone. A required missing or failing check is a blocker, not an optional confidence gap.

Use concise reporting for targeted work. Start with material findings in severity order; say when none were found and state any residual required gap. For standard work, summarize the affected workflow, material findings or open assumptions, and exact evidence gaps. For deep work, map each material production path to the failure scenario and evidence (or mark it unverified), and explain any required gap that blocks readiness. Avoid extensive Not Applicable declarations and full checklists for localized changes.

When reviewing, give findings first and order them by severity. For each material finding, name the affected file or path, concrete failure sequence, why the authoritative contract or state implies the expected behavior, user/data/security impact, and a suggested direction. Separate defects from risks, open product intent, non-blocking improvements, and unrelated defects.

Conclude with one scope-qualified readiness result: **Ready**, **Ready with minor follow-up**, or **Not ready**. Use Ready only when required evidence for that review scope is present and no material unresolved finding remains. A product authorization gap or required verification gap means Not ready.

## Special path checks

Apply these only when the changed code enters the path:

- **Shared branches:** Cover relevant legacy/sibling consumers and states such as local/remote, loading/ready/unavailable, live/preview, success/failure/retry, or original/changed owner. Choose from actual branch conditions; do not create a Cartesian test matrix.
- **Rendering and fallbacks:** Trace the final resource and overrides, then verify visible current/previous layers, readiness, opacity, transition, and failure behavior. A fallback node in a test DOM does not prove it is visible.
- **Stateful listeners:** Trace action, state change, listener predicate, effect, and next action. When failure can retrigger work, verify operation counts after the relevant delay, explicit retry, and retained intent.
- **Persistence or event producers:** Compare equivalent writers, exact outbound payloads, owner scoping, authorization, compatibility, and required downstream effects.
- **Authorization and data projection:** Trace authentication and permission checks through source reads, derived or nested projections, and the serialized response or event recipient. Test the least-privileged admitted reader and assert sensitive fields stay absent; sanitizing a response does not itself authorize the read.
- For shared providers, trace credential transport and server authorization as well as client inclusion. An authorized hook mock does not prove that the production session can obtain the data.
- **Validate then use:** Confirm that delayed use is bound to the resource, identity, and permission that were validated. Use the cross-boundary reference for redirects, proxy/resource changes, tokens, and delayed mutations.
- **Imports and approvals:** Compare preview and commit resolution/ownership; account for additions, replacements, preserved entries, and removals. On retry after partial success, confirm earlier durable steps and approved decisions remain valid.
- **User-triggered async work:** Check immediate pending feedback, duplicate-action protection, definitive versus uncertain outcomes, terminal states, and recovery after refresh/remount when relevant.
- **Merges:** When merge behavior itself is in scope, compare critical behavior in both parents and the result. Recheck after conflict resolution or integration edits.
- **Tests:** Record exact commands and results when they are needed to support the conclusion. State whether checks were executed or merely inspected; lint, type-check, or build does not prove an interaction ran.

For production/test composition, name a material difference only when it can change the conclusion. Require representative integration coverage through the real entry point or faithful composition when focused tests could pass while the shipped path fails.

When reviewing a panel, modal, drawer, or editor, confirm that dismissing it does not unexpectedly navigate. Return-navigation metadata should be consumed by explicit navigation unless the workflow documents another behavior.

## User-facing and operator changes

Inspect a close WorshipSync analogue and review the resulting experience for data completeness, clear hierarchy, frequent actions, safety-critical state, responsive behavior, accessibility, and relevant loading, empty, error, interrupted, permission, and privacy states. For meaningful user-visible changes, check the release-note requirement in release-notes/README.md and use $brand-voice.
