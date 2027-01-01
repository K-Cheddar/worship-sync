# Church SMS configuration and onboarding

**Contract status:** Phase 7B implements revisioned provider configuration, read-only Twilio relationship checks, church-admin status visibility, and a deployment-IAM-protected operational workflow. Production registration, settings, and message activation remain separate.

**Approval source:** Product-owner request, “WorshipSync — Phase 7B: Church Messaging Configuration and Onboarding,” supplied 2026-12-03.

## Purpose

Give each church an isolated, reviewable SMS setup while keeping provider credentials, registration evidence, manual availability, automatic-purpose authorization, and volunteer consent separate.

## Operator workflow

1. Create and approve a Twilio customer subaccount, the sender-type-specific U.S. registration, dedicated number, and Messaging Service using the [Phase 7B onboarding runbook](../church-sms-onboarding.md). Use A2P 10DLC registration for long codes and Toll-Free verification for toll-free numbers.
2. Use `scripts/church-messaging-config.mjs` with an explicit `--project-id` and `--church-id` to preview and apply account, sender, Messaging Service, registration status, and the manual-SMS availability setting. The project ID must match `FIREBASE_PROJECT_ID`. Every write uses an expected revision and appends a bounded audit entry; `--show` is a read-only Firestore preflight.
3. Run the CLI's read-only `--verify` check after Twilio resources and callbacks are configured. Any provider identity change clears the previous verification and requires a new check.
4. A church administrator can view setup, registration, manual, and automatic readiness in Teams → Schedules. The status view does not expose Twilio account/service IDs or credentials. It links to existing automatic-purpose controls and member consent management.

## Expected behavior

- The supported initial model is one Twilio subaccount, one dedicated U.S. sender, and one Messaging Service per church. When a Messaging Service is used, its sender pool must contain exactly that church's dedicated number. The account, number, service, callback, and registration must be checked before a send is ready.
- `registrationStatus` is one of `not_configured`, `pending`, `approved`, or `blocked`. An operator records this after checking Twilio's current sender-type-specific registration state. The read-only verifier checks account, number, service, sender-pool, and callback relationships; it does not claim to fetch or approve an A2P Brand/Campaign or Toll-Free verification.
- Every configuration write is revision-checked, audited, and secret-free. Changing the Twilio account, Messaging Service, or sender clears the provider verification. Registration and manual enablement changes retain provider verification but still increment the configuration revision.
- New manual SMS availability defaults off. Manual sends require provider readiness and the manual setting. Scheduling automation continues to require the existing separate church authorization, selected purpose/channel, server gate, current source/recipient checks, and individual consent. A status of “server and church authorization ready” does not activate any purpose or select recipients.
- Twilio webhook signatures use the per-account Auth Token configured for the Account SID in the request. The primary `TWILIO_AUTH_TOKEN` is accepted only when the callback Account SID is the primary account. Unknown accounts fail signature validation. Webhook URLs are fixed deployment configuration; status callbacks preserve the signed query string while ignoring the caller-supplied host and path.
- Parent credentials continue to target authorized subaccount v2010 account, number, and message resources. Messaging Service verification uses the target account's Auth Token because the Services API is hosted on `messaging.twilio.com`; the SDK's v2010 target `accountSid` option does not change those API credentials.
- Inbound consent commands are resolved using both the Twilio account and the receiving church sender. `OptOutType` is used when Twilio Advanced Opt-Out supplies it; otherwise STOP/START/HELP keyword aliases are recognized. The app returns empty TwiML so Twilio's configured keyword response is not duplicated. STOP remains effective when outbound SMS is disabled. START restores only complete prior consent evidence. HELP does not change consent, and none of these commands changes a schedule assignment.
- Status callbacks must match the attempt's account, recipient, and sender snapshots; a supplied Messaging Service SID must also match. Older attempts without a sender snapshot can reconcile only if the current church configuration provides one unambiguous matching account/sender/service relationship. Other callbacks are ignored.
- Existing message attempts/history retain per-message purpose, acceptance/delivery outcome, and estimated segment evidence. This phase adds no consolidated billing or church-wide usage dashboard.
- Usage reporting deferral: existing church-scoped history and `smsDeliveryAttempts` expose per-message status and estimated segment counts. A consolidated current-period summary across purposes would require additional query, pagination, and outcome-classification work; defer that UI. Segment counts are message-size estimates, not provider billing.

## Authorization and operational boundary

This checkout has no `platformAdmin` role or platform-admin UI. The selected Phase 7B operator workflow is the CLI, protected by the deployment credentials' Google Cloud IAM permissions to use Firebase Admin/Firestore. Production access must be limited operationally to designated service-account identities. Set `PLATFORM_OPERATOR_ID` to a non-secret operator identifier so configuration audit rows identify the person or process. Firestore revision history is the data audit; the CLI never stores an Auth Token in the church config document.

For webhook signatures and subaccount Messaging Service verification, configure `TWILIO_WEBHOOK_AUTH_TOKENS_JSON` as a JSON object mapping each configured subaccount SID to that account's Auth Token. Each account may temporarily map up to two tokens for controlled rotation; a callback is accepted only when exactly one candidate validates, and read-only Messaging Service verification tries the next same-account token only after an authentication rejection. The primary account uses `TWILIO_AUTH_TOKEN` when its SID is the target account. Twilio currently documents managed shared webhook keys as the preferred signing option; this phase uses account Auth Token validation through the Twilio SDK. See the [onboarding runbook](../church-sms-onboarding.md#3-configure-deployment-credentials) for storage and rotation steps. Do not log the JSON map or copy it into Firestore.

## Product decisions

- **Question/problem:** How should the platform record and verify multiple churches' provider setup without adding a new platform-admin permission system?
- **Approved behavior:** Use a deployment-IAM-protected operational CLI with revisioned, audited Firestore writes and read-only Twilio checks, plus a church-admin-safe status panel.
- **Why:** This covers onboarding and recovery while using the deployment's existing privileged access boundary; provider secrets stay outside church configuration and browser responses.
- **Approval source/date:** Phase 7B request supplied 2026-12-03.
- **Question/problem:** How should provider identity prevent one church from borrowing another church's sender or service?
- **Approved behavior:** Require an explicit church Account SID and dedicated sender, optionally one explicitly configured Messaging Service, and a verified one-number sender pool; never borrow a global sender or service.
- **Why:** Twilio's ISV onboarding model supports customer subaccounts and customer-specific registration, and exact ownership is required for tenant isolation.
- **Approval source/date:** Phase 7B request and current Twilio ISV guidance reviewed 2026-12-03.

## Implementation references

- Operator runbook: [Church SMS onboarding](../church-sms-onboarding.md)
- Server model and provider checks: `server/churchMessagingConfig.js`, `server/churchMessagingAdmin.js`, `server/smsProvider.js`
- Webhooks and sending: `server/smsInboundWebhook.js`, `server/smsStatusWebhook.js`, `server/notificationIntents.js`, `authService.js`
- Church view: `client/src/pages/Teams/components/ChurchMessagingStatusPanel.tsx`
- Tests: `server/churchMessagingAdmin.test.js`, `server/smsMessaging.test.js`, `server/smsInboundWebhook.test.js`, `server/smsStatusWebhook.test.js`, `server/smsDeliveryReliability.test.js`, `client/src/pages/Teams/components/ChurchMessagingStatusPanel.test.tsx`
- Handoff and verification record: [Phase 7B report](../testing/phase7b-church-messaging-configuration.md)

## Provider references

- [Twilio ISV onboarding architecture](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv)
- [Twilio ISV onboarding API walkthrough](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv-api)
- [A2P 10DLC requirements](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc)
- [Messaging Service resource and inbound settings](https://www.twilio.com/docs/messaging/api/service-resource)
- [Message resource and status callback parameters](https://www.twilio.com/docs/messaging/api/message-resource)
- [Webhook request signing](https://www.twilio.com/docs/usage/security)
- [Twilio webhook security and shared keys](https://www.twilio.com/docs/usage/webhooks/webhooks-security)
- [Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out)
