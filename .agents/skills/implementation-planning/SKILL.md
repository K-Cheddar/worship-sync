---
name: implementation-planning
description: Plan WorshipSync changes in proportion to their user impact, uncertainty, and operational risk. Use before substantive behavior, data, contract, synchronization, security, display, or performance work.
---

# Implementation Planning

Plan enough to select and verify a correct solution. This skill adds decision and approach guidance to the workflow in AGENTS.md; it does not require a long plan for every change.

## Choose a planning depth

Use the execution modes in AGENTS.md:

- **Targeted:** For a localized change with one clear owner, inspect the relevant implementation, immediate consumer, analogous example, and focused test. State the intended result and the smallest likely fix in working notes. Do not produce an extensive written plan.
- **Standard:** For a workflow that crosses components, lifecycle, or adjacent behavior, trace the main entry point, state owner, consumers, and meaningful failure path. Set acceptance criteria and identify the checks that cover those boundaries.
- **Deep:** For uncertain architecture or performance, authorization or tenant boundaries, persistence migration or multi-writer mutations, critical sync/display, or durable external effects, map ownership and compatibility boundaries, alternatives, consequential risks, and concrete interruption or adversarial sequences. Identify what early evidence will validate the core assumption.

Escalate when investigation reveals a new owner, contract, security boundary, persistence path, or broader blast radius. Do not write a formal plan unless it helps coordinate substantial work or is itself requested.

## Investigation and evidence

First establish the desired user or system outcome and the current implementation behavior. Search the relevant callers, consumers, tests, analogous implementations, and production entry point. Identify the authoritative owner for each material value and compare the real runtime composition with test providers, mocks, fixtures, and deferred UI when that difference can affect correctness.

For high-risk or uncertain work, name the suspected cause, the proposed core approach, and a small observation that could disprove either. Use a focused test, trace, benchmark, representative dataset, or safe runtime probe as appropriate before building substantial supporting mechanisms. Do not create a separate proof-of-concept project for a well-understood fix.

For performance changes, record a representative baseline and preserve environments that already work. Measure the outcome the operator experiences, not only render counts or internal timings. For startup or sync, separately identify replication progress, completed processing, and the time until the application is genuinely usable.

If early evidence shows the core approach does not solve the problem, reassess the hypothesis and consider removing or replacing the approach before adding more fallbacks, retries, or defensive state.

Reuse relevant investigation and verification evidence in later steps. Revisit only evidence invalidated by new implementation changes or findings.

## Product Decision Check

Apply this check when changing observable behavior, data handling, or an operator workflow. Keep it brief for a routine correction.

1. Find the relevant [Feature Contract](../../../docs/features/README.md), if one exists. If it does not, inspect current behavior and adjacent workflows to understand what the request changes.
2. Separate confirmed intent from observations in code/tests and from assumptions. Code, tests, and agent-authored notes describe behavior but do not authorize consequential product decisions.
3. Identify material changes to actions, automation, data replacement/preservation/deletion, matching, sources of truth, public contracts, permissions, compatibility, or scope.
4. Name the authorization source for each consequential behavior: the current request, a confirmed applicable contract, or an explicit prior product-owner decision. Preserve a confirmed contract unless the user explicitly authorizes changing it.
5. Ask only when consequential intent remains unresolved. State the real options and tradeoffs, pause only the dependent change, and continue independent authorized work.

Routine implementation decisions and fixes that restore confirmed behavior are agent decisions; this check is not approval for each engineering choice.

## Select and reassess the solution

Prefer an existing pattern, a justified extension of an existing abstraction, or a small local correction. Add a new abstraction only when it reduces demonstrated duplication, complexity, or risk.

For focused fixes, roughly 50-100 added lines is the existing warning threshold, not a limit. Reassess substantial work too when complexity grows unexpectedly, new state owners or mechanisms appear, new defects recur, or hardening still fails the original outcome. Consider code that can be removed, stale or competing state, premature generalization, and scope growth. Simplify or replace an unsuccessful implementation when evidence supports it.

Keep consequential decisions and material behavior changes in the relevant Feature Contract. Do not add planning paperwork, scoring, hard time limits, or line limits.

## Plan verification, not a command inventory

Name the evidence needed for the changed behavior and its relevant failure path. Pick focused tests and applicable lint, type, integration, build, or runtime checks under the single policy in AGENTS.md. Reuse already-passing evidence unless a later edit invalidated it. Separate required evidence from optional additional confidence; a missing required check remains a blocker.

Include production-context integration coverage when a material difference in providers, authentication, permissions, data sources, module/runtime behavior, or deferred UI could let focused tests pass while the shipped path fails. For regressions, preserve the original failure condition in the reproduction when practical. Keep broader browser and repository-wide suites conditional on risk or CI availability.

## Planning notes

For targeted work, retain concise notes as needed; no fixed headings are required.

For standard or deep work, make the following clear somewhere in the plan or working notes:

- Outcome and acceptance criteria.
- Confirmed intent and any consequential authorization source.
- Current and intended behavior, plus important adjacent behavior to preserve.
- Relevant owners, consumers, production composition, and failure path.
- Main risks or open questions.
- Required implementation evidence and any optional confidence checks.

Use the specialist skills only when the changed mechanism reaches their domain, including $react-quality, $react-state-performance, $display-window, $overlay-synchronization, $floating-window-ui, $persisted-mutation-safety, $schedule-mutation-safety, $reliable-state-mutations, $pouchdb-migrations, and $brand-voice.

For user-facing work, inspect a close WorshipSync analogue before designing UI. Plan its data model and rendering relationship, frequent actions, safety-critical state, and applicable loading, empty, error, interrupted, responsive, permission, privacy, and accessibility behavior. Review the resulting experience from the operator's perspective before completion.
