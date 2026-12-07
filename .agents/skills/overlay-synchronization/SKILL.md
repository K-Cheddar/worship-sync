---
name: overlay-synchronization
description: Protect WorshipSync stream overlay state transitions, timing, Firebase replication, ordering, and current/previous exit behavior. Use when changing overlay reducers, send/clear flows, remote listeners, or overlay synchronization.
---

# Overlay Synchronization

Use this skill for overlay state, send/clear behavior, timing, and synchronization. Use $display-window as well when audience-visible rendering, readiness, animation, or stream composition changes. Use persisted-mutation or reliable-state guidance when the change adds shared writes, async ownership, or durable retry.

## Establish the current path

Inspect the current overlay model and routing before editing. Overlay state has a live value and an exiting value; the current store may route through output slots as well as legacy presentation state. Do not assume a single global stream owner.

Relevant paths commonly include:

- client/src/store/presentationSlice.ts: state shape, empty/data helpers, send/clear reducers, remote reducers, transition timestamps and sequences.
- client/src/store/store.ts: local publication, echo filters, debounced listeners, and remote ordering predicates.
- client/src/context/globalInfo.tsx: per-key Firebase subscriptions and remote action dispatch.
- client/src/components/DisplayWindow/DisplayWindow.tsx and client/src/pages/Stream.tsx: audience rendering and current/previous values.
- client/src/pages/OverlayController/ and related TransmitHandler components: operator entry points.

Confirm the applicable Feature Contract in docs/features/README.md. Separate confirmed operator behavior, implementation behavior, and assumptions.

## Preserve transition and ordering guarantees

Overlay fields can be published as separate Firebase values and observed in different orders. When one overlay replaces another, inspect both event orders:

1. The new live overlay arrives before the old overlay's empty value.
2. The old empty value arrives before the new live overlay.

The outgoing overlay must remain available for its exit, then stop reappearing on later changes. A clear must not replay stale previous data. Preserve the current timestamp and transition-sequence ownership rules through local writes, remote reducers, listener predicates, and rendering.

The implementation has transition-sequence-aware checks in addition to timestamp compatibility. Inspect the current helpers and tests before changing a predicate. Do not replace them with a data-present/data-empty branch or copy a historical snippet without proving it preserves both event orders. Different overlay types can have type-specific data and remote handling; verify each affected type rather than assuming every reducer is identical.

Check the full update path: operator action, local state transition, per-key publication, remote subscription, debounced listener predicate, remote reducer, current/previous render, and clear or retry action. Echo suppression must not block a late-joining stream surface from receiving already-live content. Current behavior uses shared helpers such as shouldApplyIncomingOverlayPayload; inspect their real conditions rather than reintroducing a type-specific workaround.

Stream composition must remain transparent. Keep shared synchronization timing separate from any local render-only grace period needed to finish an exit animation. Animation completion must not create a new synced write.

## Adding or changing an overlay type

Search the existing overlay types and trace their complete producer/consumer contract. Update only the applicable pieces:

- Type and persisted/synchronized shape, including compatibility for older values.
- Empty and has-data helpers, active-overlay selection, clear-all, clear-except, and transition-preservation logic.
- Local and remote reducers, including timestamp/sequence rules and echo behavior.
- Snapshot publication, listener exclusion, debounce predicate, Firebase subscription, and remote action dispatch.
- DisplayWindow props/visibility/rendering, stream route wiring, operator controls, and preview.
- Focused state, listener, and rendering tests for the relevant transition and failure paths.

An overlay may share a single active layer with other overlay types. Verify replacement, explicit clear, clear-all, late join, repeated send, and any overlap with the other live content lanes affected by the change.

## Verification and regressions

Follow the general verification policy in AGENTS.md. Select focused evidence by changed boundary; do not run every overlay or display suite by default.

Useful regression locations include client/src/store/presentationSlice.test.ts for reducer transitions, client/src/store/store.test.ts for publication/listener ordering, client/src/utils/overlayRemoteSync.test.ts for remote sync behavior, and client/src/components/DisplayWindow/__tests__/DisplayWindow.corePaths.test.tsx plus the affected overlay component test for rendering.

Retain these known failure mechanisms in deep review when relevant:

- Separate Firebase key events can arrive clear-first or clear-last; an empty event from the same transition must not erase the outgoing layer before its exit.
- A later clear must retire stale previous data so it cannot replay.
- A late-joining stream page must receive an already-live overlay without allowing stale or out-of-order payloads to overwrite newer state.
- Media readiness and local animation timing can change when an exit starts or finishes; image and video overlays require their own readiness and lifetime checks.
- Repeated GSAP transitions can stop after a context cleanup if timeline ownership is wrong. Inspect the current useGSAP lifecycle and verify repeated sends; do not copy a historical ref/timeline workaround without confirming it matches the current API.
- Board-post data and other overlay types may have different emptiness, ordering, or event-sequence semantics. Preserve their tested behavior rather than inferring it from participant overlays.
- A local exit animation must finish after a late device start without extending shared expiry or keeping underlying item content hidden beyond the exit.

When rendering is involved, also load the relevant display transition, media lifecycle, and regression references from $display-window. Historical regression details are prompts for the matching mechanism; unrelated overlay variants do not need a full matrix.
