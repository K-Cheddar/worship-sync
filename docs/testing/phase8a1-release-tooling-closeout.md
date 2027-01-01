# WorshipSync Phase 8A.1: Release-Tooling Security Closeout

**Review date:** December 3, 2026  
**Repository:** `worship-sync-3`, branch `in-progress-3`  
**Runtime checked:** Node.js `v24.12.0`; global npm CLI `11.15.0`  
**Status:** Closeout implementation and focused verification are **COMPLETE**. Release-candidate verification remains **BLOCKED** because the fresh root audit still reports two high-severity release-tooling findings and no supported dependency update clears them. No security exception was requested or recorded.

## Before and after behavior

**Before:** semantic-release used two `@semantic-release/npm` prepare plugins with `npmPublish: false`. They ran `npm version` for the root and client packages. The existing custom prepare hook updated `client/src/version.json`. The release commit assets omitted both lockfiles.

**After:** a small local prepare hook writes the semantic-release version to root/client `package.json`, root/client `package-lock.json`, and `client/src/version.json`. The release commit includes all five version files. The `@semantic-release/npm` plugin is no longer configured or a direct root dev dependency, but remains installed transitively because semantic-release depends on it. **This does not clear the audit findings.**

**Behavior intentionally unchanged:** conventional-commit version calculation, release notes, changelog, `chore(release): <version> [skip ci]` commit message, `v<version>` tags, GitHub Release creation, `published`/`version`/`tag` outputs, no-release outputs, Heroku/Electron release coordination, and no npm registry publication. No application or provider runtime code changed.

## Dependency findings and audit evidence

Fresh registry-backed audits completed after the release-hook change using npm CLI `11.15.0`. Each command exited `1` because its audit report contains vulnerabilities, not because the advisory endpoint was unavailable:

| Tree | Current audit results | Audit exit | Evidence |
| --- | --- | ---: | --- |
| Root, including release tools | 33 total: 2 high, 31 moderate | 1 | [audit JSON](../../artifacts/phase8a1/root-audit-networked.json), [exit code](../../artifacts/phase8a1/root-audit-networked.exit-code.txt) |
| Root production-only (`--omit=dev`) | 9 total: 0 high, 9 moderate | 1 | [audit JSON](../../artifacts/phase8a1/root-production-audit-networked.json), [exit code](../../artifacts/phase8a1/root-production-audit-networked.exit-code.txt) |
| Client | 30 total: 0 high, 29 moderate, 1 low | 1 | [audit JSON](../../artifacts/phase8a1/client-audit-networked.json), [exit code](../../artifacts/phase8a1/client-audit-networked.exit-code.txt) |

The production-only root report contains no npm or tar entries; its nine moderate package entries include direct `firebase-admin` and `pouchdb` findings plus their transitive dependencies. The client report has no high findings; direct vulnerable entries include `@sentry/vite-plugin`, `babel-jest`, `electron-builder`, `jest`, `pouchdb-browser`, and `vite-plugin-pwa`. The linked JSON reports preserve each package's installed node path, affected range, advisory IDs, severity, and `fixAvailable` value.

The fresh root audit reports two **indirect** high package entries: `npm@11.21.3` and `tar@7.5.22`. The `npm` entry is an aggregate finding propagated from its nested dependencies; it does not identify a standalone npm advisory. The separate `tar` entry carries the advisories below. Neither is a direct vulnerable dependency.

The installed and locked release-tooling path is:

```text
semantic-release@25.0.9
└─ @semantic-release/npm@13.2.0
   └─ npm@11.21.3
      └─ tar@7.5.22 (bundled; package-lock marks it inBundle)
```

The npm CLI also resolves this bundled `tar` through its `libnpmdiff`, `node-gyp`, and `pacote` dependencies. `npm ls` confirms these exact versions after the config change. `npm ls --omit=dev @semantic-release/npm npm tar --all` returns an empty tree, and the lockfile marks the npm/tar nodes as dev dependencies. Thus these specific findings are not in the production-only root installation. That separate audit returned 9 moderate findings in other production dependencies and no high findings.

The fresh root audit identified these advisories for the nested tar version. Ranges and severities below are from that registry audit response; upstream advisory classifications can differ.

| Advisory | Affected `tar` range in audit snapshot | Snapshot severity |
| --- | --- | --- |
| [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) | `>=7.5.22 <8.0.0` | High |
| [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) | `<8.0.0` | High |
| [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73) | `>=7.5.5 <8.0.0` | High |
| [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg) | `<8.0.0` | High |
| [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5) | `<8.0.0` | High |
| [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r) | `>=7.5.22 <8.0.0` | High |
| [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6) | `>=7.5.5 <8.0.0` | High |
| [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339) | `>=7.5.5 <8.0.0` | High |
| [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83) | `>=7.5.22 <8.0.0` | High |
| [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh) | `<8.0.0` | High |
| [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x) | `>=7.5.0 <8.0.0` | High |
| [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27) | `<8.0.0` | High |
| [GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p) | `>=7.0.0 <8.0.0` | Moderate |
| [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m) | `<8.0.0` | High |
| [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv) | `<8.0.0` | High |
| [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp) | `<8.0.2` | High |
| [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945) | `>=7.5.22 <8.0.0` | High |
| [GHSA-ph3c-p786-j4rp](https://github.com/advisories/GHSA-ph3c-p786-j4rp) | `>=7.0.0 <7.5.24` | High |
| [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9) | `<8.0.0` | High |
| [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x) | `<8.0.0` | High |

An additional upstream review found [GHSA-5mp5-f8vr-fwgg](https://github.com/isaacs/node-tar/security/advisories/GHSA-5mp5-f8vr-fwgg), a Low-severity tar advisory affecting versions through `8.0.3`, including `7.5.22`; the advisory lists `8.0.4` as patched. It was not present in the prior lockfile audit snapshot. The upstream [node-tar release list](https://github.com/isaacs/node-tar/releases) now lists `8.1.2` as the latest release. This upstream fix is not present in npm's bundled copy.

## Remediation review

- **Stable semantic-release/npm update:** `@semantic-release/npm@13.2.0` is the current stable plugin and still brings npm 11. The [14.0.0-beta.2 release](https://github.com/semantic-release/npm/releases/tag/v14.0.0-beta.2) upgrades to npm 12, but it is prerelease software. The official [npm CLI v12.2.2 lockfile](https://raw.githubusercontent.com/npm/cli/v12.2.2/package-lock.json) still bundles `tar@7.5.22`; this does not fix the affected package. The prerelease plugin also requires Node `^22.22.2 || >=24.15`, while the inspected release runtime is Node `24.12.0`.
- **semantic-release upgrade:** semantic-release 26's [official release notes](https://github.com/semantic-release/semantic-release/releases) require Node `26.13.0` minimum. This repository and its release workflows target Node 24, so that major is not a compatible supported upgrade here.
- **npm override:** the flagged `tar` is embedded in npm's bundled dependencies (`inBundle: true`). A root override cannot rewrite files inside that npm distribution, and the actual installed tree remains at `tar@7.5.22`. A root-level tar override is not a remediation.
- **npm audit's automated suggestion:** the fresh root report proposes `semantic-release@21.1.2` as a breaking major downgrade. Its published dependency metadata selects the `@semantic-release/npm` `^10.0.2` line, which brings npm `^9.5.0`; the earlier isolated `@semantic-release/npm@10.0.6` trial raised 2 critical and 27 high findings and was reverted. The downgrade was not applied. See the [trial audit](../../artifacts/phase8a/root-npm-audit-plugin-trial.json) and [fresh root report](../../artifacts/phase8a1/root-audit-networked.json).
- **Local version preparation:** because both npm plugin instances used `npmPublish: false`, their required behavior was version updates, not registry publishing. The upstream plugin documentation confirms that `npmPublish: false` still updates the package version. Its prepare implementation invoked `npm version` for each package; no root/client `preversion`, `version`, or `postversion` lifecycle scripts currently exist. The tested local hook now performs those version writes directly and includes both lockfiles in the release commit. This avoids configuring the npm plugin for release preparation, but semantic-release still installs it transitively, so the audit blocker remains.

No `npm audit fix --force`, lockfile metadata edits, installed-package edits, audit threshold changes, or security exception were made.

## Release behavior verification

`node --test scripts/prepare-release-versions.test.js` passed 3 tests. The integration test creates a temporary repository and local bare Git remote, substitutes a local fake publisher, and removes the fixture afterward. It verified:

- Conventional `feat:` commit selected version `1.1.0` from `1.0.0`.
- Root/client manifests, both lockfile root versions, and `client/src/version.json` all became `1.1.0` and were present on the local release tag.
- Release notes and changelog preparation ran; the release commit message remained `chore(release): 1.1.0 [skip ci]`; tag remained `v1.1.0`.
- The release wrapper wrote `published=true`, `version=1.1.0`, `tag=v1.1.0`; a following docs-only commit wrote `published=false`, empty version/tag, and created no new tag.
- The fixture did not load the real GitHub publisher, create a GitHub release, publish an npm package, deploy, or modify the real repository's Git refs.

The audited npm package itself remains installed transitively but is no longer a configured semantic-release plugin. The configured preparation hook does not invoke npm's `version` command. The workflow's install commands still invoke the runner-provided npm CLI.

## CI credential exposure and temporary isolation

The release workflow uses `actions/checkout` with `GH_RELEASE_PAT` and leaves checkout credentials persisted by default. The PAT is therefore available in the checkout's Git config during root/client dependency installation and tests; it is also passed as `GITHUB_TOKEN` to the semantic-release step. A compromised install-time dependency could inspect that credential. The web build receives `SENTRY_AUTH_TOKEN` in its build step. Electron release build jobs also checkout with the PAT before installing dependencies and receive the Sentry token for their build. The Heroku API key is used in a separate deployment job/step and is not present during release-job dependency installation. No npm registry token is needed or configured because npm publishing is disabled.

The CI workflows select `node-version: 24` but do not pin a specific npm CLI distribution. In this verification environment, global npm `11.15.0` contains `tar@7.5.15`; the root lock's npm `11.21.3` separately contains bundled `tar@7.5.22`. The runner's exact npm/tar versions must be inventoried in CI. The `npm ci` commands do exercise the runner-provided package extraction code when unpacking lockfile packages; no untrusted package or archive was used here.

Temporary mitigations until a patched supported npm distribution is available:

- Keep release-candidate verification blocked; do not waive the high-severity gate or activate staging/production delivery.
- Use isolated, ephemeral release runners with no unrelated production secrets. Do not expose the write-capable release token during dependency installation; arrange read-only checkout/install access and provide a least-privilege write token only for the release operation.
- Keep release runs limited to protected, reviewed refs and preserve dependency lock integrity. Do not run the privileged release workflow for untrusted code.
- Remove these mitigations only after a supported release plugin/npm bundle contains a patched tar, the workflow's actual npm/tar versions are verified, clean installs succeed, and fresh root, client, and production-only audits complete with the required gate. Any security exception still requires explicit owner approval.

## Readiness and remaining external operator actions

| Area | Verdict | Remaining gate |
| --- | --- | --- |
| Phase 8A application stabilization | **COMPLETE** | Existing client (10,358 tests) and Firestore emulator server (1,858 pass, 2 documented skips) evidence remains the Phase 8A baseline. This closeout changes release tooling and documentation only. |
| Release-candidate verification | **BLOCKED** | Fresh audits completed; the root still has two high-severity release-tooling findings and no supported compatible remediation was found. No security-owner exception is recorded. |
| Staging | **NO-GO** | No staging deploy or authenticated staging smoke test. Complete security, provider, IAM/rules, RTDB, mixed-version, contact-index, and physical-device checks below first. |
| Production activation | **NO-GO** | Requires staging sign-off, security-owner closure, a production change window, and separate operator authorization. |

No external operational steps were executed. Remaining operator work is:

1. Confirm the GitHub runner's exact Node/npm/tar versions, compare them with these local audit results, and retain runner audit evidence before reconsidering release-candidate readiness.
2. Rotate and revoke exposed Cloudinary and CouchDB/Cloudant credentials; inspect and restrict Cloudinary unsigned-upload presets. Complete the CouchDB/Cloudant tenant-isolation review.
3. Verify deployed Firebase IAM and browser-deny rules with the actual deployment identities. Complete RTDB credits permissions/sync, viewer and cross-church denial, and mixed-version checks.
4. Complete low-end Android first-sync/restart/recovery and physical Android/PWA/Electron/projector/monitor/stream/OBS acceptance in staging.
5. Compare Firestore indexes with the target projects and deploy only reviewed missing indexes. Upgrade every contact-index writer, then perform the bounded inspect/audit/backfill sequence only in an approved change window.
6. Review each church's Twilio sender, Messaging Service, registration, callbacks, consent, and verified provider configuration. Keep environment/channel gates off until staging approval; use controlled test-only recipients for the first provider sends.
7. Keep production scheduler, automatic email/SMS, migration, index deployment, deployment, and message activation behind their separate recorded operator approvals.

## Verification record

| Check | Result |
| --- | --- |
| Release preparation and workflow output fixture | **PASS** — `node --test scripts/prepare-release-versions.test.js`, 3/3; no real publisher or external release. |
| Root clean install | **PASS** — fresh scratch copy; `npm ci --ignore-scripts` and `npm ls --depth=0` both exited 0. [Install log](../../artifacts/phase8a1/root-clean-install-networked.log), [exit code](../../artifacts/phase8a1/root-clean-install-networked.exit-code.txt). |
| Client clean install | **PASS** — `npm ci --offline --ignore-scripts` against a scratch copy of the client manifests/lockfile. |
| Root audit | **FAIL: findings remain** — `npm audit --json`, exit 1; 33 total (2 high, 31 moderate). [JSON](../../artifacts/phase8a1/root-audit-networked.json), [exit code](../../artifacts/phase8a1/root-audit-networked.exit-code.txt). |
| Production-only root audit | **FAIL: findings remain** — `npm audit --omit=dev --json`, exit 1; 9 moderate and no high. [JSON](../../artifacts/phase8a1/root-production-audit-networked.json), [exit code](../../artifacts/phase8a1/root-production-audit-networked.exit-code.txt). The flagged npm/tar nodes are excluded by `npm ls --omit=dev`. |
| Client audit | **FAIL: findings remain** — `npm audit --prefix client --json`, exit 1; 30 total (29 moderate, 1 low), no high. [JSON](../../artifacts/phase8a1/client-audit-networked.json), [exit code](../../artifacts/phase8a1/client-audit-networked.exit-code.txt). |
| Dependency tree | **PASS** — `npm ls @semantic-release/npm npm tar --all` confirms the transitive `13.2.0 -> 11.21.3 -> 7.5.22` path; the production-filtered `npm ls --omit=dev @semantic-release/npm npm tar --all` prints an empty tree (npm exits 1 because no packages match). |
| Changed-file syntax | **PASS** — `node --check release.config.js`, `node --check scripts/prepare-release-versions.js`, and `node --check scripts/prepare-release-versions.test.js`. |
| Package/lock/version consistency | **PASS** — root and client manifests, lockfile metadata, and `client/src/version.json` all report `2.41.2`; JSON parsed successfully. |
| `git diff --check` | **PASS** — no whitespace errors; Git emitted its standard LF-to-CRLF notices for two documentation files. |

The full client and server suites were not rerun; no application runtime code or client dependency changed. The existing Phase 8A evidence remains the verification record for application behavior.
