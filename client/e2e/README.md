# Schedules performance browser check

From the repository root, `npm run test:e2e:all` includes all authenticated Playwright and standalone client browser suites, including this performance check. See [aggregate test commands](../../docs/testing/aggregate-test-commands.md) for the complete inventory and reporting behavior.

## Focused responsive browser suites

From `client/`, run either suite with `npm run test:e2e:responsive-navigation` or `npm run test:e2e:board-controller-mobile`; run both sequentially with `npm run test:e2e:browser`. These checks use the existing root Playwright dependency and require Node.js 24, dependencies installed with `npm ci` at the repository root and `npm ci --prefix client`, plus the Playwright Chromium browser. Install Chromium with `npx playwright install chromium` (Linux CI also needs `--with-deps`). The suites start local Vite fixtures on ports 3108 and 3112, use synthetic data, and do not require a live church or credentials. Keep those ports free while the checks run.

Run `npm run test:e2e:song-library-responsive` to render the real shared library component with synthetic songs in Chromium at 390, 768, 1024, and 1440 pixels. It checks compact and table layouts, wrapping and overflow, search and selection controls, and the distinct standalone/controller actions. Screenshots go to `node_modules/.cache/song-library-responsive-screenshots`; no church account or data is used.

GitHub Actions runs them through the separate **Focused Client Browser Checks** workflow, where you can choose one suite or both. It installs Chromium and its Linux libraries and has a 15-minute job timeout. Both suites took about 28 seconds locally with dependencies and Chromium already installed; allow about 5–10 minutes for a fresh Ubuntu CI run, mostly for dependency and browser setup. The CI duration is an estimate. Normal pull request checks and local agent validation gain no browser setup or execution time.

From `client/`, run `node e2e/schedules-performance.mjs` with Playwright and Chromium available. Set `PLAYWRIGHT_MODULE_PATH` to an existing Playwright package when it is not installed in this checkout. The runner uses a deterministic fixture (52 generated occurrences, 260 saved occurrences with 260 assignment rows, 20 members, UTC), blocks remote requests, and profiles the real Teams shell and `ScheduleTab` in Chromium. It reports first and repeat visits, browser long tasks, React Profiler commits, CDP CPU samples, module-resource timings, and a rapid switch away while the real lazy section module is held pending. It starts and stops a local Vite server on port 3113, then builds and previews the same fixture in production mode on port 3114 using an ignored cache directory under `node_modules`.


# Isolated smoke navigation regressions

From `client/`, run `node e2e/responsive-navigation.mjs --smoke`. This uses the real Teams editor, scheduling page, shared smoke assertions, and synthetic church/team/service data on localhost. It checks a view-only first team followed by an editable team, an empty next period, restoration of controls, and rejection of error text as an empty state. API responses are local fixtures; no saved authentication or live church is used. The authenticated suite still requires the disposable-church prerequisites in `docs/testing/smoke-coverage.md`.

# Service-plan refresh scroll regression

From `client/`, run `npm run test:e2e:service-plan-refresh`. It mounts the real `FloatingWindow` and `ControllerServicePlanView` with a local long-plan fixture in Chromium, then verifies native scroll anchoring and expanded-note continuity after an insertion above the reading position, plus a nearby reading position after deleting the visible item. The check needs the existing root Playwright dependency and Chromium, and requires no church account or authentication.

# Unavailable-source thumbnail scaling and drawer layering

From `client/`, run `npm run test:e2e:unavailable-source-thumbnail`. It mounts the real `StaticSlideThumbnail` and shared thumbnail geometry in Chromium, checks proportional status sizing as the grid zoom, viewport, and orientation change, and samples the rendered drawer area to verify that a mobile controller drawer paints above the saved-thumbnail unavailable indicator. It uses local fixture data and needs no church account or authentication.

# Public service viewer efficiency check

From `client/`, run `npm run test:e2e:service-public-efficiency`. It mounts the real `ServicePublicView` with a generated 120-item demo snapshot, advances its one-second clock, opens and closes a resource preview, and repeats viewer/home route transitions. It reports optional JS heap data when Chromium exposes it, DOM node counts, loaded resource counts, and rendered item counts. Samples are observational; the check enforces stable rendered content and a clean browser console without imposing a memory threshold. It uses the existing root Playwright dependency and Chromium and does not require a church account or credentials.

# Scheduling settings responsive visual review

From `client/`, run `npm run test:e2e:scheduling-settings-review`. The isolated Chromium fixture mounts the real scheduling settings route and components with local API and permission fixtures. It checks the three settings sections, church defaults, one- and multi-team leader views, inherited and disabled notification summaries, saved and preview timelines, no-team defaults, save/discard/failure/pending states, and authorization confirmation. It captures the six requested viewport widths plus representative mobile states under `artifacts/scheduling-settings-review/`. It does not use church credentials or send messages. Playwright Chromium must already be installed.

# Published schedule change review

From `client/`, run `npm run test:e2e:schedule-change-review`. The isolated Chromium fixture mounts the actual read-only change panel with deterministic API responses. It checks meaningful changes, accepted/queued/failed/uncertain/missing evidence, no-change, loading and retry states, a large scrollable detail set, modal focus restoration, an editor-gated view, no horizontal overflow, and no mutation or message dispatch requests. It captures the open mixed-change review at 360, 390, 768, 1024, 1280, and 1920px under `artifacts/schedule-change-review/`. It needs the existing root Playwright dependency and Chromium, but no church account or credentials.
