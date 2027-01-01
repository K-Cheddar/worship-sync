# Phase 7B: Church messaging configuration and onboarding

**Branch:** `in-progress-3`  
**Verdict:** **COMPLETE** for the Phase 7B software scope. Church onboarding and production activation remain manual operational steps.  
**Phase 8A readiness:** **READY to begin release stabilization.** This is not a production go-live approval.

## Scope and existing infrastructure reused

Phase 7B extends the existing `churchMessagingConfigs` model, Twilio adapter, inbound consent handler, delivery-status reconciliation, `smsConsents`, `smsDeliveryAttempts`, notification intents, and Scheduling Automation settings. It does not add a second messaging configuration store, provisioning service, worker, purpose, billing system, or production configuration.

The church configuration now normalizes and supports:

- Church ID, Twilio Account SID, optional Messaging Service SID, and one dedicated U.S. sender number.
- Registration status (`not_configured`, `pending`, `approved`, or `blocked`). Approval is an operator attestation; the read-only verifier does not claim to fetch or approve a Brand or Campaign.
- Revisioned audit history, bounded to 50 safe rows. Provider identity changes increment `configRevision` and clear the previous verification. Audit actor values are allow-listed to short operator identifiers or email principals.
- Provider verification tied to the current revision and an identity fingerprint. Verification checks an active target account, number ownership, service ownership, exactly one number in the service pool, effective inbound callback URL/method, and a public status callback URL.
- Manual SMS availability, existing church authorization for automatic SMS, selected automatic purposes, recipient consent, and server dispatch gates as separate decisions.

Old `providerAccountId` values remain readable for account-scoped webhook mapping. Old configurations without the new current verification are not sendable until an operator verifies them.

## Administration and tenant boundaries

There is no platform-admin role or suitable platform-admin UI in this checkout. The selected restricted operator workflow is `scripts/church-messaging-config.mjs`, with Firestore access controlled by the operator environment's Firebase Admin credentials and Google Cloud IAM. Every invocation requires an explicit `--project-id` that must exactly match `FIREBASE_PROJECT_ID`, plus exactly one `--church-id`. `--show` is a read-only Firestore preflight; edits are previews unless `--apply` is present; writes and verification records require `--expected-revision`. Identity uniqueness is enforced transactionally across churches.

The CLI reads or writes only the selected church document. It returns safe configuration/audit fields and never writes a provider credential to Firestore. Limit its service account to designated platform operators and set `PLATFORM_OPERATOR_ID` to a non-secret operator identifier. The Google Cloud IAM policy was not independently exercised from this local checkout; confirm that policy during deployment readiness review. No unauthenticated platform configuration HTTP endpoint was added.

Church administrators can view the `Church text message setup` panel in Teams > Schedules. The status endpoint calls the existing church-admin authorization check and returns a safe projection without Twilio account/service IDs or credentials. The panel shows registration and verification status, sending number, manual availability, automatic church authorization/server gate, setup problems, and links to existing Scheduling Automation and member-consent controls. It does not duplicate purpose controls or accept provider credentials.

## Provider model and onboarding assumptions

The runbook uses Twilio's current ISV onboarding model: a WorshipSync primary account with a church customer subaccount, church-specific registration, dedicated sender, and Messaging Service. Twilio's [ISV onboarding guide](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv) documents the parent/subaccount model; [A2P 10DLC requirements](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc) govern registration and Campaign association. A parent business profile does not itself attest that each church's customer/campaign registration is approved. Provider approval and timing remain provider-controlled.

Implementation assumptions are explicit: one Twilio account, one dedicated sender, and at most one Messaging Service per church; a configured service pool must contain exactly that sender. Multiple senders, per-purpose services, automated provider registration, and Campaign approval fetching are unsupported. A mismatch fails closed and must be resolved before activation.

## Sending, consent, and callbacks

`createSmsProviderForConfig` requires the church's explicit target account and sender. It never borrows a global target account, number, or service. When a service is configured, sends include both the dedicated `From` and that `MessagingServiceSid`. Every attempt snapshots Account SID, sender, service, and recipient; status callbacks must match account, sender, recipient, attempt/message identity, and the signed callback correlation where used. A supplied service SID must match. A legacy attempt without a sender snapshot can be reconciled only through one unambiguous current church configuration.

Inbound webhook authentication selects credentials only from the configured Account SID. `TWILIO_WEBHOOK_AUTH_TOKENS_JSON` maps known church subaccount SIDs to one Auth Token or up to two same-account tokens during a planned rotation. The primary `TWILIO_AUTH_TOKEN` is accepted only when `AccountSid` exactly matches the configured primary SID. The handlers validate the signature against the candidates for that one account and accept only exactly one match. Unknown accounts, invalid signatures, and ambiguous signatures fail closed. Fixed public HTTPS callback URLs are used; request host data is not trusted. The [onboarding runbook](../church-sms-onboarding.md#3-configure-deployment-credentials) documents storage and rotation steps. Twilio currently documents managed shared webhook keys as its preferred option; Phase 7B uses the supported Auth Token validation path through Twilio's SDK.

After signature validation, inbound consent commands must map both account and receiving sender to exactly one church. Authenticated Advanced Opt-Out `OptOutType` values are supported; keyword aliases remain supported. STOP records an auditable church-and-phone opt-out even while outbound delivery is disabled. START restores only complete prior consent evidence. HELP is handled by the Twilio-configured response; WorshipSync does not send a duplicate response and does not mutate consent for HELP. Ordinary replies do not alter assignments. All commands are idempotent by church and provider Message SID.

Manual messages and consent-verification SMS require provider readiness and manual availability. Automatic sends independently require the existing church authorization, selected purpose/channel, default-off server gates, current source and recipient eligibility, and valid church-scoped consent. Disabling automatic delivery does not disable otherwise valid manual SMS. A provider identity change clears verification and blocks pending dispatch until reverified. Existing consent and STOP history remain in the church's consent records; each onboarding operator must confirm that the recorded consent text and purpose cover the configured church program before enabling sends.

## Usage evidence

Existing church-scoped message history and `smsDeliveryAttempts` retain per-message outcome and estimated `messageSegmentCount`. No aggregate current-period usage UI was added: combining every purpose and delivery outcome requires extra query, pagination, and classification work, so that UI is deferred under the Phase 7B scope. Segment counts are estimates for message sizing and are not provider billing totals.

## Verification

Static checks were run before the final focused test pass. The final workspace state passed:

| Check | Result |
| --- | --- |
| Changed JavaScript syntax (`node --check`) | Pass |
| Release-note JSON parse | Pass |
| `git diff --check` | Pass (Git printed its normal LF-to-CRLF notice for `server/churchMessagingConfig.js`) |
| Client ESLint: `npm.cmd run lint:check --prefix client` | Pass, zero warnings |
| Client TypeScript: `npm.cmd run type-check --prefix client` | Pass |
| Client production build: `npm.cmd run build --prefix client` | Pass; Vite emitted non-blocking mixed static/dynamic import and large-chunk advisories |
| Focused server unit tests | 76 passed, 0 failed |
| Church-admin status endpoint test | 1 passed, 0 failed |
| Church status panel component test | 3 passed, 0 failed |
| Firestore emulator tests | 18 passed, 0 failed |

Focused unit command:

```text
node --import tsx --test --test-concurrency=1 server/churchMessagingAdmin.test.js server/smsMessaging.test.js server/smsInboundWebhook.test.js server/smsStatusWebhook.test.js server/smsDeliveryReliability.test.js
```

Church-admin status command:

```text
node --import tsx --test --test-name-pattern="church messaging status" server/teamAvailabilityWorkflow.test.js
```

Client component command:

```text
npm.cmd test --prefix client -- --runInBand --runTestsByPath src/pages/Teams/components/ChurchMessagingStatusPanel.test.tsx
```

Firestore emulator command was run through `scripts/run-firestore-emulator-tests.ps1` with PowerShell execution-policy bypass and this `TestCommand`:

```text
node --import tsx --test --test-concurrency=1 --test-name-pattern=Firestore server/churchMessagingAdmin.firestore.test.js server/notificationIntents.test.js
```

That selected the revision/duplicate-sender transaction test and existing Firestore-backed scheduling SMS authorization, consent, processor budget, delivery recovery, and late-callback evidence cases. The 18 passing test names and emulator output are retained in [the Firestore log](logs/phase7b-firestore-emulator.txt); the other focused test logs are [server unit](logs/phase7b-server-unit.txt), [church-admin status](logs/phase7b-church-admin-status.txt), and [client component](logs/phase7b-client-component.txt).

The server unit tests use controlled/mocked Twilio clients and signed test payloads; the Firestore emulator tests use the `demo-worshipsync` project. No live Twilio REST/webhook call, production Firestore write, Campaign registration, number purchase, deployment, index deployment, scheduler setup, or SMS activation was performed. The full Phase 8A server/client suites were intentionally not run.

## Remaining manual onboarding and production prerequisites

For each pilot church, the authorized operator must create/select its Twilio subaccount; complete the church's actual profile, Brand/Campaign and required sender registration; obtain the dedicated number; configure its single-sender Messaging Service, Advanced Opt-Out replies, and exact inbound/status callbacks; place the appropriate account token in the deployment secret store; apply and verify configuration through the CLI; and review audit/status output. Approval must be confirmed in Twilio before the operator records `approved`.

Before any staging or production send, verify deployment IAM access, account-specific callback authentication, SMS consent wording and evidence, STOP/START/HELP behavior with controlled test recipients, and manual SMS enablement separately from automatic church authorization, purpose selection, and server gate activation. The code handoff performed no live-provider verification and does not activate any gate.

Phase 7B's software scope is complete and ready for Phase 8A release stabilization. Phase 8A should retain the existing delivery-safety tests and confirm production IAM/secret-store configuration before any separately authorized production onboarding.
