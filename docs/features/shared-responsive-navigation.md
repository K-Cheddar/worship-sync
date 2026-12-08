# Shared responsive application navigation

**Status:** Confirmed product intent. **Source:** Mobile & Song Library UX Improvements, Phase 2 request, December 6, 2026.

## Purpose

Provide one predictable set of destinations for ordinary WorshipSync workflows on mobile web, installed PWAs, Capacitor apps, and tablets. The responsive shell, active route, current session, capabilities, and existing permissions determine what appears. The bar does not grant access; route guards and page authorization remain authoritative.

## Primary destinations

| Destination | Route | Availability |
| --- | --- | --- |
| Home | `/home` | Guest, human, and operator workstation sessions allowed to open Home |
| Plans | `/teams-and-services/services` | Signed-in human session with service-plan capability and view permission; legacy `/plans` links continue to redirect |
| Songs | `/song-library` | Session allowed by current route rules and song-library capability |
| Schedule | `/my-schedule` | Signed-in human session with scheduling capability; personal schedule stays self-scoped |
| More | `/more` | Guest, human, and operator workstation sessions allowed to open the ordinary application |

The selected primary destination follows the current pathname. Plans covers nested Service Plans routes. Song creation is a focused route and never presents the primary bar. Workstation sessions do not receive Plans or Schedule shortcuts. Guest sessions receive Home, Songs, and More when the Song Library route allows access. Display-linked sessions keep their existing output routes and do not enter this shell.

## Responsive shell

- The shared bar is fixed to the bottom of the viewport below the 1024 CSS-pixel desktop breakpoint. The same CSS-width rules apply to browser, PWA, and Capacitor surfaces; native-platform detection does not select the layout.
- The bar uses readable labels, icons, selected-state styling and semantics, visible keyboard focus, at least 44px touch height, and left/right/bottom safe-area insets. Phone and tablet widths use the same destinations.
- At desktop widths, existing toolbar menus, workspace headers, sidebars, and Home directory remain in place. No additional desktop navigation rail is introduced.
- Shared page shells reserve navigation clearance once and preserve page scroll ownership. Existing route tabs remain secondary navigation inside Teams and Church Administration. Plan-editor action bars remain above the shared bar.
- Shared shell clearance is zero at desktop widths and includes the fixed bar plus the bottom safe area below the desktop breakpoint. Modal dialogs and the actual Song Library details drawer suppress the bar while active; closing either restores it. Navigation is also absent from authentication, public/accountless routes, song creation, presentation controllers, dedicated output pages, and Current Service Workspace/Viewer surfaces.
- Browser history, deep links, native route handling, dirty-edit confirmation, and Phase 1 song draft persistence remain active.

## More

More groups only destinations supported by the current session, platform capabilities, and permissions: enabled presentation and auxiliary controller profiles from the shared registry, Credits Editor, Board moderation, Current Service Workspace, Current Service Viewer, My Teams, Teams and Services, Resources, Church Administration, display links and copyable browser-source URLs, and support/privacy/terms. Account preferences and device/integration settings remain reachable from the existing account menu and Church administration route. The two Current Service surfaces remain separate because workspace editing and following a live plan serve different tasks. Song Library, Plans, and Schedule remain primary destinations and are not repeated as More links.

## Phone Home

Phone Home provides:

- An upcoming service plan when a permitted plan has a future start time or date.
- The signed-in user's next dated assignment from the existing self-scoped schedule endpoint.
- A small set of frequent, permission-aware actions selected for the user's session and role.
- A resume action when an editable song draft is available under the existing scoped draft owner.

The optional plan and assignment requests run independently and only for authorized signed-in users at compact widths. Request state is scoped to the current account, church, role, access, permissions, and database. Assignments must identify the current user with `serving[].isMe`; dates and times use the church time zone where available. The plan card opens that exact saved plan. Empty or failed results do not create empty cards. The existing full Home directory remains the desktop experience. No scheduling automation, notifications, favorites, or recent-song history is added.

## Entry and loading

On phones, App Entry identifies WorshipSync, places Sign in first, and offers Explore the demo as a clear secondary action. Church creation, pairing, support, privacy, terms, existing redirect state, and auth recovery remain supported. Long product highlights stay available at larger widths but do not precede the phone actions. Guest sample content remains visibly distinct from church content.

Startup continues using the existing WorshipSync bootstrap presentation and real auth/bootstrap states. This phase does not add fabricated progress or rewrite synchronization startup.

## Boundaries

This contract changes only responsive navigation and ordinary-app entry surfaces. It does not alter access tiers, route authorization, persistence, synchronization, service planning, presentation rendering, dedicated display output, native OAuth, or Phase 3 Song Library/editor workflows.

## Product decisions

- **2026-12-06 — Use Home, Plans, Songs, Schedule, and More.** Plans maps to `/teams-and-services/services`; Schedule maps to the self-scoped My Schedule; More is curated from available tools and current permissions. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request.
- **2026-12-06 — Replace feature-specific mobile shortcut bars.** Teams and Services and Church Administration keep their nested route tabs and desktop navigation, but their fixed mobile bottom group shortcuts are replaced by the shared bar. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request.
- **2026-12-06 — Select layout by available width.** Use the same responsive breakpoints for mobile web, PWA, and native Capacitor layouts. Preserve existing desktop navigation and immersive output layouts. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request.

## Verification references

`client/src/utils/navigationEligibility.test.ts`, `client/src/utils/primaryNavigation.test.ts`, `client/src/components/PrimaryNavigation/PrimaryNavigation.test.tsx`, `client/src/pages/More.test.ts`, `client/src/pages/home/homeDashboard.test.ts`, `client/src/pages/home/DisplayOutputDirectory.test.tsx`, `client/src/pages/__tests__/Home.test.tsx`, `client/src/pages/AppEntry.test.tsx`, `client/src/utils/sessionRouteAccess.test.ts`, `client/e2e/home-launcher.mjs`, `client/e2e/account-responsive-navigation.mjs`, and `client/e2e/my-schedule-service-cards.mjs` cover shared eligibility, output-copy behavior, Home ownership/date rules, selected states, guest and role differences, More link access, account navigation, Home entry, signed-in My Schedule navigation, and responsive browser rendering. Song Library drawer visibility and dismissal behavior remain covered by `client/src/pages/SongLibrary.test.tsx` and `client/src/components/FilteredItems/FilteredItems.test.tsx`.
