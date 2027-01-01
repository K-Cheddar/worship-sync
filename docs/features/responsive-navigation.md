# Teams and Services navigation

**Status:** Confirmed product intent. **Source:** Responsive Navigation Redesign request, 2026-10-13, refined by the Mobile Navigation Refinement request, 2026-10-14, and the Compact Mobile Toolbar and Navigation Layout request, 2026-10-14.

## Purpose and behavior

Desktop retains direct, uncollapsed access to every authorized page, grouped under Services, Scheduling, and Teams, plus the existing icon-only sidebar option. Ordinary app pages use the customizable shared bar described in the [shared responsive navigation contract](shared-responsive-navigation.md) below the desktop sidebar breakpoint. Within Teams and Services, the shared bar instead provides Home and each non-empty authorized Services, Scheduling, and Teams group; the existing section tabs remain text-only and horizontally scrollable, with the active tab kept in view. Navigation controls remain available during lazy loading, immediately select the requested destination, and retain existing unsaved-change confirmation.

| Teams workspace group | Ordered pages | Default URL |
| --- | --- | --- |
| Services | Services, Templates, Equipment, Service setup | `/teams-and-services/services` |
| Scheduling | Schedules, Forms, Messages | `/teams-and-services/schedules` |
| Teams | Teams, Members, Positions, Team roles, Qualifications | `/teams-and-services/groups` |

The global Plans destination opens `/teams-and-services/services`; legacy `/teams-and-services/plans` links continue to redirect there. Contextual group shortcuts open the first available page in that group. Existing page URLs are unchanged, including Equipment at `microphones` and Teams at `groups`. Permissions filter pages before grouping; empty groups are omitted and a partially accessible group opens its first authorized page. Scoped team editors retain the existing Availability label for their restricted Forms workflow. The contextual Home destination uses the Teams navigation guard and returns to the ordinary shell.

The full Menu drawer uses the same utilities and functional groups on all viewport sizes: Home, What's New, About, and interface zoom remain accessible. Menu → Home resolves to the existing Home page. Shared primary navigation remains available across eligible ordinary app pages, including Home.

The separate **My Teams** Home card opens `/teams-and-services/groups` directly. The administrative **Teams and Services** entry keeps its `/teams-and-services` destination, including its existing stored-route behavior.

For Teams and Services below the desktop sidebar breakpoint, a compact 48px application toolbar stays visible while scrolling. It contains the universal Menu and compact sync/account controls; the page title and icon are omitted because the secondary route tabs identify the page. Route tabs stay directly below the toolbar in normal layout flow. Only the page's content scrollport moves. The Service Plan keeps its own compact details affordance and plan actions available. At desktop widths, the full toolbar keeps its existing title, icon, and church branding, while its sync/account summary stays on one compact row like Resources. Other shared-shell consumers not covered by this and the Church Administration contract keep their current layout; optional header collapse support remains available to pages that explicitly opt in. The shell reserves the fixed bottom bar and safe-area height, and the fixed service-plan action bar uses the same clearance.

Secondary route tabs use the shared Tabs primitive; labels never compress, horizontal scrolling keeps the selected tab visible, and browser history controls the selected state. The shared primary bar has 44px minimum touch targets, active-route announcements, safe-area padding, and is absent on focused, public, authentication, and immersive routes.

Teams and Services use the shared temporary pending-route mechanism to select a requested destination before its lazy page is ready. The Teams navigation guard continues to own unsaved-edit confirmation separately.

## Editor action navigation contract

For ordinary editors across Teams, Services, and Church Administration:

- **Close** dismisses the current panel, modal, drawer, or editor.
- **Cancel** abandons the current editing operation, confirming unsaved changes when needed.
- **Back** navigates to an explicitly identified previous destination or parent view and respects dirty and active-save guards.
- **Save** persists changes without navigating unless the workflow explicitly requires otherwise.
- **Return context** supplies an optional destination; it must not override Close or Cancel automatically. Retain it while closing/reopening editors and consume it only on explicit return navigation, including its history and stored metadata.

Use separate intention-revealing handlers for dismissal and navigation. Explicit workflow exits, such as canceling a dedicated full-page wizard, may differ when documented. **Approval source:** Member Editor Navigation and Navigation Antipatterns request, 2026-10-23.

## Boundaries

No pages are combined. Authorization and direct-route enforcement, data models, persisted navigation routes, lazy loading, workflows, and API behavior remain unchanged. Controller, projector, monitor, stream, public pages, authentication, and Home layouts are outside this redesign.

## Product decisions

- **2026-12-14 - Restore contextual Teams and Services navigation.** On mobile and narrow windows, the shared bar shows Home and authorized Services, Scheduling, and Teams groups; each group opens its first eligible section. Existing route tabs, permission filtering, desktop sidebars, pending-route feedback, and dirty-edit confirmation remain. **Approval source:** WorshipSync - Restore Contextual Mobile Workspace Navigation request.

- **2026-12-06 — Use shared app navigation across ordinary workflows.** The five primary destinations are Home, Plans (`/teams-and-services/plans`), Songs (`/song-library`), Schedule (`/my-schedule`), and More. Teams-specific route groups stay as secondary tabs; the former Services/Scheduling/Teams bottom shortcuts are removed. Existing route mappings, sidebars, permissions, pending navigation, and dirty-edit confirmation remain. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request, 2026-12-06.
- **2026-10-23 — Open My Teams on the Teams page.** The My Teams Home card navigates directly to `/teams-and-services/groups`; the separate administrative Teams and Services entry retains its root route and stored navigation behavior. **Approval source:** current WorshipSync time-zone access fix request, 2026-10-23.
- **2026-10-14 — Keep the Teams and Services toolbar visible while scrolling.** Approved behavior: use a compact, always-visible toolbar below the desktop sidebar breakpoint, remove the page title/icon from that row, keep route tabs directly below it, and let only the content scrollport move. Preserve the current desktop toolbar and other shared-shell layouts. The request identifies header collapse and sticky collisions as the source of layout instability and asks for more space in Service Plan while keeping its controls accessible. **Approval source:** Compact Mobile Toolbar and Navigation Layout request, 2026-10-14.
- **2026-11-23 — Keep Teams and Services account controls compact at desktop widths.** The desktop toolbar retains its title, icon, and church branding, and the sync/account summary uses the same compact single-row layout as Resources. **Approval source:** current request to use the compact Resources toolbar on Teams and Services and Church Administration.

## Verification references

`teamsNavSections.test.ts`, `TeamsSidebarNav.test.tsx`, `TeamsMobileShortcuts.test.tsx`, `TeamsNavigationGuardContext.test.tsx`, `TeamsAndServices.test.tsx`, `AppWorkspaceShell.test.tsx`, and `client/e2e/responsive-navigation.mjs` cover the three destination mapping, selected icon treatment, shared route tabs, responsive shell, route transitions, and content clearance.
