---
name: display-window
description: Protect WorshipSync live display rendering across projector, monitor, stream, preview, media, overlays, timers, and Electron windows. Use when changing or reviewing a shared display path.
---

# Display Window

## Architecture references

Use this skill for live display constraints. Load only references whose mechanisms reach the change:

- `references/architecture.md` and `references/transition-model.md` for A/B ownership, modes, readiness, and interruption.
- `references/invariants.md` for the audience contract.
- `references/media-lifecycle.md` for media ownership and the bounded Electron surface pool.
- `references/debugging.md` for opt-in readiness tracing.
- `references/regressions.md` for relevant display failure scenarios.
- `references/remote-displays.md` for stream transparency and auxiliary output behavior.
- `$overlay-synchronization` for overlay state, timing, and Firebase ordering.

Preparation manifests are controller-owned lifecycle data. Read the remote display reference when changing manifest publication, output pairing, mirroring, or remote Electron warming; the transition stage consumes manifests but must not become their publication owner.

## Purpose and production path

DisplayWindow changes can affect projector, monitor, stream, previews, Electron windows, media playback, timers, overlays, and synchronization. Treat shared display state as high risk until its actual consumers are understood.

Identify the affected surface and follow its real route:

- Projector browser: `client/src/pages/Projector.tsx` → `client/src/containers/FullscreenPresentation.tsx` → `DisplayWindow`.
- Projector-full/Electron: `client/src/pages/ProjectorFull.tsx` handles board takeover and delegates to `FullscreenPresentation` in headless mode.
- Monitor: `client/src/pages/Monitor.tsx` → `FullscreenPresentation` → `DisplayWindow` with monitor layout.
- Stream: `client/src/pages/Stream.tsx` renders `DisplayWindow` directly.
- Editing or previews: inspect the relevant editor, `PresentationPreview`, and overlay preview path.

`FullscreenPresentation` is the shared projector/monitor fullscreen boundary. It maps current and previous presentation data, timers, output ID, transition state, local-video state, and monitor layout to DisplayWindow. Browser fullscreen gates rendering; Electron marks its output fullscreen, and headless projector windows bypass that gate.

For a shared renderer or transition, inspect `client/src/components/DisplayWindow/DisplayWindow.tsx`, `client/src/containers/FullscreenPresentation.tsx`, the relevant subcomponent, and `client/src/store/presentationSlice.ts` when state, sync, or transmission matters. For a local subcomponent edit, start with its caller and test; follow other routes when shared behavior can reach them.

## Core display contract

DisplayWindow renders a fixed 1920×1080 reference surface and scales it into its measured container. Do not replace it casually with a responsive layout.

Current presentation content and previous presentation content form the incoming and outgoing layers. Transition identity must include visual content, not only box IDs, because some slide flows reuse IDs while changing words or backgrounds. Retire stale previous layers after their transition.

For a stream change, preserve all of these:

- The page background remains transparent. Never add an opaque stream stage behind the composition.
- Stream item content and stream overlays are separate lanes. Automatic overlay visibility and operator-controlled item blocking are separate state.
- The applicable overlay lane and cross-type handoff must not stack unrelated live overlays or replay stale previous content. Use `$overlay-synchronization` for the state and remote-order contract.
- Shared timing controls cross-device send, expiry, and ordering. Local render timing may let a receiving device finish an exit it has already started.
- A local exit grace remains render-only; animation completion must not add synced Redux/Firebase writes.
- When a cleared overlay moves to the previous lane, replace a full-lifetime keep-alive with the short exit window. Item content should return after the exit, not after the original duration.
- New overlay types require explicit review of shared clock/sequence ordering, late-start exit completion, clear behavior, and item-layer return timing.

## Transitions and media

Keep outgoing media mounted until its exit completes; promote incoming media only after it is ready to paint. Preserve the existing HLS and local-cache fallback behavior.

When changing image or video behavior:

- Do not change an image element’s source mid-fade unless the underlying media intentionally changed. Same-media cache promotion should wait until after the transition.
- Preserve a playing outgoing video through fade-out when possible. For an incoming video, use a poster or still only as a readiness fallback, then transition to the playing video when ready.
- Avoid a video-to-still-to-fade exit caused by unmounting the global video element too early.
- Verify readiness and lifetime separately for image-only, video, and text transitions when those branches are affected.

Known failure shapes to retain in deep review when relevant:

- Reused box IDs with changed content can skip the outgoing layer if keys use only IDs.
- Remote media-cache URL promotion during a fade can flash an image.
- An outgoing video can become a still poster before its fade completes.
- Stream overlays can replay stale exit data after a cross-type handoff or clear.
- Independent clear and live Firebase events can arrive in either order.
- An image overlay’s local exit should not start before the image is ready.
- Same-background transitions can skip background motion while still animating changed text.
- Empty/image-only slides and Electron windows can expose timing bugs hidden by text-heavy browser previews.

## Review and verification by affected path

Small diffs still need evidence for the shared display mechanism they affect. Follow only reachable paths:

- Check projector browser and projector-full behavior when a shared fullscreen or projector path changes.
- Check content-only and full-monitor modes when monitor layout or its shared boundary changes.
- Preserve stream transparency whenever stream output or shared display styling changes.
- For overlay timing, clear, or sync, check both clear-first and clear-last sequences, stale previous cleanup, late-start local exit, and item-layer return as applicable.
- Cover current/previous cases such as slide, text, Bible/free text, timer, image, or video only when the changed code can render them.
- Check Electron-specific behavior when the changed code depends on Electron windows, media surfaces, or runtime composition.

Follow the single verification policy in AGENTS.md. Select the focused state, display, component, or integration tests that exercise the changed path. Add browser, Electron, build, or broader suite evidence when a real runtime boundary or release-readiness claim requires it. State any required surface or runtime evidence that remains missing.
