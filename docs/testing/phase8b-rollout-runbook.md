# Phase 8B: Controlled staging and production rollout runbook

**Status:** Prepared during Phase 8A. No Phase 8B operations were executed.
**Required release:** `in-progress-3` candidate after the Phase 8A blockers are closed.
**Production activation:** Requires a separate operator authorization and change window.

This runbook distinguishes local/read-only checks from provider reads, Firestore writes, infrastructure deployment, message sends, and activation. Do not paste secret values into chat, tickets, build logs, command history, or generated reports.

## 1. Release coordination and entry gates

1. Freeze and review the release branch. Record the commit, Node `24.x`, build ID, dependency audit, and rollback artifact. Require the Phase 8A code review and current full-suite verification.
2. Close the repository-wide security blockers in [the Phase 8A report](phase8a-release-stabilization.md): rotate and revoke exposed credentials; verify Cloudinary unsigned-upload preset restrictions; complete the CouchDB/Cloudant credential and tenant-isolation review; and close the npm release-toolchain high-severity finding or obtain a documented security-owner exception. The report must retain separate staging and production verdicts.
3. Confirm the target low-end Android tablet’s fresh initial synchronization, warm restart, and recovery in staging. Complete physical Android/PWA/Electron presentation acceptance and the RTDB credits permission, credits-sync, viewer/cross-church denial, and mixed-version checks listed in `docs/phase-7.1-release-blocker-report.md`.
4. Verify Firebase IAM with the actual deployment/operator identities. Confirm direct browser Firestore access remains denied by deployed rules. A local emulator run is not proof of deployed IAM or rules.
5. Name the staging owner, security approver, on-call operator, pilot church, controlled recipient devices, rollback owner, and change-window dates. Keep the pilot church isolated from normal congregational recipients.

## 2. Verify configuration without exposing secrets

Use the hosting provider’s secret manager. Verify presence, scope, and access without echoing values. Keep production `FIRESTORE_EMULATOR_HOST` unset.

| Purpose | Exact variables |
| --- | --- |
| App runtime | `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `AUTH_SESSION_SECRET`, `AUTH_VOLUNTEER_PORTAL_SECRET`, `AUTH_APP_BASE_URL`, `NODE_ENV` |
| Existing identity/storage integrations | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `COUCHDB_HOST`, `COUCHDB_USER`, `COUCHDB_PASSWORD` |
| Server-side Cloudinary | `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Automatic email | `SCHEDULING_AUTOMATION_EMAIL_ENABLED` (default `false`), `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, optional `RESEND_FROM_NAME` |
| Automatic SMS and Twilio callbacks | `SCHEDULING_AUTOMATION_SMS_ENABLED` (default `false`), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WEBHOOK_AUTH_TOKENS_JSON`, `TWILIO_INBOUND_CALLBACK_URL`, `TWILIO_STATUS_CALLBACK_URL` |
| Church-specific Twilio sender | The Messaging Service SID and sender phone number are stored on that church's `churchMessagingConfigs/{churchId}` record and verified against Twilio. Set them with `--messaging-service-sid` and `--sender-phone-number` in the revisioned CLI. There is no supported global sender environment-variable fallback. |
| Operator attribution | `PLATFORM_OPERATOR_ID` (non-secret operator identifier) |

`AUTH_VOLUNTEER_PORTAL_SECRET` must be a stable dedicated secret of at least 32 random bytes, shared across server processes and distinct from `AUTH_SESSION_SECRET`. `AUTH_APP_BASE_URL` must be the canonical public HTTPS origin. Cloudinary credentials stay server-only; do not use `VITE_CLOUDINARY_*` variables. Twilio webhook tokens are per-account and must not be reused across accounts. Follow the account-specific rotation procedure in `docs/church-sms-onboarding.md`.

## 3. Confirm Firestore indexes and deployment order

1. Compare the candidate `firestore.indexes.json` with the indexes deployed in the exact staging and production projects. Phase 8A adds no index definition and performs no index deployment; actual deployed parity was not inspected.
2. If the candidate requires indexes not already deployed, deploy them **before** enabling code paths that query them. This command changes cloud infrastructure and must be run only with the reviewed project ID:

   ```powershell
   npm run firebase:update-indexes -- --project <FIREBASE_PROJECT_ID>
   ```

3. Confirm index build completion in Firebase Console before proceeding. Do not deploy Firestore rules or run an index command against a project selected only by ambient credentials.

No general schema migration is required by the Phase 8A code changes. The volunteer contact index is a separate operational data migration and follows the next section.

## 4. Roll out volunteer contact-index coverage safely

Deploy the updated contact-index writers to every server first. Stop old processes and upgrade any external roster writer before activating coverage. Keep `AUTH_VOLUNTEER_PORTAL_SECRET` consistent across the writers and operator.

The following commands all require explicit project and church IDs. Set `FIREBASE_PROJECT_ID` and the server secret through the approved operator environment; do not put their values in shell history.

**Read-only inspection** (reads Firestore; no marker or roster writes):

```powershell
node scripts/backfill-volunteer-contact-index.js --project-id=<FIREBASE_PROJECT_ID> --church=<CHURCH_ID> --inspect-only --max-members=10000
```

Review the reported counts and completion state. The command never prints contact values. If the result is incomplete, raise the member cap only after confirming the expected church size and scan cost.

**Coverage audit** (writes the coverage marker; requires an approved data-change window):

```powershell
node scripts/backfill-volunteer-contact-index.js --project-id=<FIREBASE_PROJECT_ID> --church=<CHURCH_ID> --audit-only --apply
```

**Backfill and audit** (writes derived fields on roster records and the coverage marker):

```powershell
node scripts/backfill-volunteer-contact-index.js --project-id=<FIREBASE_PROJECT_ID> --church=<CHURCH_ID> --backfill --apply
```

The backfill rechecks fresh transactional snapshots, audits all records, and only enables indexed reads after complete coverage. Collisions are retained and block recovery for that contact until roster ownership is resolved. Incomplete coverage keeps the paginated authoritative fallback. Do not run either mutating command during Phase 8A or before all writers are upgraded.

## 5. Review each church’s Twilio configuration

Confirm A2P Brand/Campaign approval, current phone-number ownership, Messaging Service membership, one-number sender pool, and public HTTPS callback URLs with the provider. Registration approval is an operator attestation and must not be inferred from account access.

**Read-only Firestore preflight** (no provider call, no write):

```powershell
node scripts/church-messaging-config.mjs --project-id=<FIREBASE_PROJECT_ID> --church-id=<CHURCH_ID> --show
```

**Preview provider verification** (read-only Firestore, but makes Twilio REST reads):

```powershell
node scripts/church-messaging-config.mjs --project-id=<FIREBASE_PROJECT_ID> --church-id=<CHURCH_ID> --expected-revision=<REVISION> --verify
```

Review account, sender, Messaging Service, number-pool, registration, and callback results. Then, if the evidence is correct, persist the verification with an explicit revision. This writes Firestore audit/configuration state:

```powershell
node scripts/church-messaging-config.mjs --project-id=<FIREBASE_PROJECT_ID> --church-id=<CHURCH_ID> --expected-revision=<REVISION> --verify --apply
```

Configuration edits are previews until `--apply` is supplied. Every write requires the current `--expected-revision`; reload `--show` after any revision conflict. Provider identity changes clear the prior verification. The CLI does not provision Twilio resources or approve a campaign.

## 6. Prepare one controlled staging pilot

1. Deploy the reviewed server and web build to staging. Confirm same-origin API routing, canonical HTTPS, session behavior, `AUTH_APP_BASE_URL`, WebAuth/session secrets, and browser-deny Firestore rules.
2. Start with email/SMS environment gates off. Use a dedicated Twilio test account or a clearly controlled staging subaccount. Initial provider send verification must use explicitly controlled **test-only** email addresses and phone numbers; do not use congregational recipients or distribution lists.

### Processor CLI contract

The processor accepts exactly one execution mode: `--dry-run` (the default when no mode is supplied), `--execute`, or `--live`. Named options use the `--name=value` form and may appear only once:

- `--church=<id>`
- `--team=<id>` (requires `--church`)
- `--period=YYYY-MM` (requires `--church` and `--team`)
- `--cycle=<id>`
- `--limit=<n>` (whole number from 1 through 100; defaults to 100)

`--limit` caps the number of scheduling **actions** admitted for processing. One action may fan out to multiple recipients or messages, so `--limit=1` is not a one-recipient or one-message guarantee.
3. Run the processor dry-run. It is read-only and does not acquire/write the execution lease:

   ```powershell
   node --import tsx scripts/process-scheduling-automation.js --dry-run --church=<CHURCH_ID> --limit=10
   ```

   Inspect only safe counts, due actions, scope, and deferred work. `--limit=10` caps actions, not recipients or messages. Do not copy contact-bearing output into artifacts.
4. If the run plan is correct, `--execute` writes cycle/action/form/recipient state but makes no provider calls. Its limit is also an action limit:

   ```powershell
   node --import tsx scripts/process-scheduling-automation.js --execute --church=<CHURCH_ID> --limit=10
   ```

5. Verify a fresh dry-run sees only intended pending work. Initial provider send testing must use explicitly controlled **test-only** email addresses and phone numbers under an approved staging change. `--live` can persist work and send messages when every server, church, team, purpose, consent, and provider gate is open. `--limit=1` still permits one action to reach multiple recipients or messages:

   ```powershell
   node --import tsx scripts/process-scheduling-automation.js --live --church=<CHURCH_ID> --limit=1
   ```

   Do not use `--live` as a preview. Confirm one expected message, provider acceptance/callback reconciliation, purpose/channel history, consent/STOP behavior, no duplicate on rerun, and no unintended historical backfill. Unknown SMS outcomes must remain held for review; never retry them by hand without reconciling delivery evidence.

## 7. Activate the production scheduler and delivery in layers

1. Configure exactly one Heroku Scheduler job for the processor at the reviewed cadence. Keep a single invocation in flight; do not configure a second job or parallel worker. The new durable global execution lease rejects overlaps and expires after the eight-minute processor budget plus the five-minute action-claim lease. The provider concurrency/rate governor remains process-local and is not a distributed rate limiter.
2. Before any live job, run and review a production-scoped dry-run. Confirm it uses the intended Firebase project and church scope, and that no test/emulator environment is loaded.
3. Enable manual SMS only after the church’s verified provider configuration and manual-sending readiness have been reviewed. Manual SMS is separate from automatic SMS authorization.
4. Keep `SCHEDULING_AUTOMATION_EMAIL_ENABLED=false` and `SCHEDULING_AUTOMATION_SMS_ENABLED=false` until the pilot owner approves each channel. Enable email and SMS through their separate server gates and church-level controls.
5. For automatic SMS, authorize it through the existing church-admin setting, then choose only the specific implemented purpose/channel required for the pilot. Published schedules, availability requests/follow-ups, assignment confirmations, and upcoming reminders have independent controls. Do not infer automatic authorization from Twilio registration, a manual SMS setting, email activation, or another SMS purpose. Replacement invitations remain explicitly reviewed/manual.
6. Start with one church and `--limit=1`, using controlled test-only recipients for initial provider verification. This limits scheduling actions, not individual recipients or messages; verify the action, intent, attempt, segment estimate, provider SID/status, consent record, and accepted/uncertain/retryable result before increasing scope. The CLI hard limit is 100 actions; the processor budget is eight minutes. Automatic SMS shares a per-invocation limit of 10 recipient requests and 30 estimated segments. Published-schedule operations retain their 200-recipient/400-assignment-slot bounds.
7. Monitor Heroku process completion/overlap, processor lease events, due/claimed/review-required work, email intent outcomes, SMS attempts and callbacks, contact-index coverage, provider errors, opt-outs, segment estimates, and staging/prod authentication/error rates. Message segments are sizing estimates, not provider billing totals.

## 8. Emergency disable and rollback

1. Stop new automatic provider calls first: set `SCHEDULING_AUTOMATION_SMS_ENABLED=false` and `SCHEDULING_AUTOMATION_EMAIL_ENABLED=false` in the hosting configuration, then restart the app/worker so the process reads the disabled gates. These are production config writes.
2. Disable the church automation master and individual purpose/channel settings through the existing revisioned settings UI. Disable manual SMS separately if needed. Do not restore an older unverified Twilio sender configuration.
3. Pause/remove the Heroku Scheduler job to stop new invocations. Leave the durable execution lease and action/intent history intact; an in-flight operation may finish or remain uncertain.
4. Reconcile accepted messages from callbacks and provider history before any retry. Preserve delivery fences and STOP/consent history. Do not delete intents, reset attempt state, or replay uncertain SMS to force a clean dashboard.
5. Roll back code only with a version that preserves the current Firestore document shapes and callback/attempt reconciliation. Do not roll server code back to a version that can bypass verification, reuse an obsolete sending identity, or discard current contact-index ownership data.
6. Record affected churches, job invocations, provider outcomes, gate changes, and the approver. Re-enable one purpose at a time only after the incident owner closes the cause.

## Commands that change external state

| Operation | Effect |
| --- | --- |
| `... --show` | Read-only Firestore configuration read |
| `... --verify` | Read-only Firestore plus Twilio REST reads |
| `... --verify --apply` | Twilio REST reads, then writes verification/audit state to Firestore |
| Contact `--inspect-only` | Read-only Firestore inspection |
| Contact `--audit-only --apply` | Writes contact-index coverage marker |
| Contact `--backfill --apply` | Writes derived roster fields and coverage marker |
| Processor `--dry-run` | Read-only Firestore queries |
| Processor `--execute` | Writes cycles, actions, forms, recipients, and processor state; no provider calls |
| Processor `--live` | Writes durable state and may send authorized email/SMS |
| `firebase:update-indexes` | Deploys Firestore indexes to the selected cloud project |
| Heroku config/scheduler changes | Changes live deployment gates or activation schedule |

No command in this runbook authorizes production by itself. Each write, provider call, deployment, send, and activation requires the change owner’s separate recorded approval.
