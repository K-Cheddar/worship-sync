# Live service multi-output presentation

Confirmed intent: current user requests, December 6–7, 2026.

## Purpose and operator workflow

Operators prepare content and send it to the named displays assigned to their active controller. Each display has its own Live state, clear action, quick links, and optional mirror sources. Shared displays remain shared only when an administrator assigns them to more than one controller.

## Product decisions

- The display registry is church-scoped configuration. Presentation slots are keyed by stable display ID and exist for every registered push display. Leaving a controller does not clear church-wide live presentation state; a full church or account reset still clears it before the new church is loaded.
- A controller's controllable displays are the enabled push outputs resolved from its existing `controllerProfiles.outputIds` assignment and the caller's visible display profiles. Pull displays have no presentation slot or Live control. Read-only source previews never count as controllable displays.
- One controllable display has its individual Live control. Two or more also have Live on All: a mixed or off state turns every controllable display on; an all-on state turns them all off. Clear All clears the enabled push displays available in the active controller's display panel, preserving existing clear transitions and stream-overlay semantics.
- Display configuration can edit the controller assignments directly. `controllerProfiles.outputIds` remains the only assignment source of truth. Multiple profiles may share a display; the existing sharing warning and default-send behavior remain in place. A new display has no mirror sources, and its initial controller assignments are visible and editable before creation.
- Mirror configuration is per destination and refers to stable display IDs. The preferred source is only a quick-action default. It never starts mirroring by itself. An absent legacy configuration preserves the prior implicit same-type source behavior and never adds newly compatible cross-type sources automatically. An explicit source list controls the choices, and an explicitly empty list means no sources. New displays are saved with an explicit empty list.
- Projectors and monitors may mirror each other, including across profiles. Stream displays may mirror other streams. Cross-profile Stream mirroring remains unavailable until stream overlay lanes, transparency, and local media ownership can be followed safely. The UI does not offer unsupported combinations.
- A mirrored projector or monitor follows the source render profile and its church-wide visual defaults inside the destination screen's physical viewport. Destination screen overrides, window/headless behavior, local video audio controls, resolution, and aspect ratio remain local to that destination; the source screen's private overrides are not copied. As a result, identical slide content can scale or wrap differently on displays with different physical dimensions. Local capture devices remain device-owned: a mirror does not open a second capture device, and media unavailable on the destination keeps the existing fallback behavior. Shared video follows the source media identity and playback cue.
- New mirror starts are checked against the current church registry, enabled state, compatible profile, allowed-source configuration, and the no-chain/no-cycle rule at both local and remote state boundaries. Connected writes serialize against the current Firebase output graph so concurrent starts cannot create a chain or cycle. If an active relationship becomes unavailable after a source is disabled, removed, or disallowed, the destination holds the last displayed source frame, keeps its independently staged content, and shows a clear Stop action. Stopping restores the staged content.
- Mirror settings use a separate church-scoped Firebase node so an older client editing display rows cannot overwrite these new fields. Existing display/controller IDs and the legacy built-in presentation keys remain unchanged.
- Aux, Presentation, Overlay, and future controller profiles use the same capability-based display behavior. The display name comes from the registry; a source preview is read-only unless that display is assigned to the active controller.

## Product decisions and authorization

The December 6, 2026 request authorized independent Live controls, scoped bulk actions, inline display assignments, configured mirroring, and preserving existing churches. The December 7, 2026 request explicitly supersedes the earlier same-profile-only restriction for Projector/Monitor pairs, requires those pairs to inherit the source's visual presentation while retaining destination identity and staged content, and asks that unsupported combinations stay unavailable. It also authorizes church-wide source selection without automatically expanding existing source lists. Stream cross-profile combinations remain disabled because they cross the separate overlay-lane, transparency, and local-media contracts that this iteration does not verify end to end.

## Behavior intentionally unchanged

- The projector, monitor, and stream built-ins retain their existing IDs and legacy Firebase keys for mixed-version clients.
- Current slide payloads, transitions, video synchronization, media preparation, stream overlay lanes, and display settings continue using their existing render profiles.
- A mirror source's Live state and content are never changed by a destination's mirror, Live, or Clear action.
- Existing controller permissions, shared-display warnings, disabled-display behavior, and default-send targeting remain authoritative.

## Verification references

`presentationOutputs.test.ts`, `presentationFollow.test.ts`, `selectLiveOutputs.test.ts`, `useControllerPageLifecycle.test.tsx`, `TransmitHandlerOutputs.test.tsx`, `AuxControllerPreviewMedia.test.tsx`, and `SurfacePresentationPreviews.test.tsx` cover reducer, lifecycle, controller, media continuity, and preview behavior. `client/e2e/multi-display.mjs` uses an isolated Realtime Database Emulator in Chromium and Electron, mounts real `DisplayWindow` surfaces, checks both Projector/Monitor directions, verifies the source layout and restored stage, and compares the source and mirrored video playheads after the destination joins playback.
