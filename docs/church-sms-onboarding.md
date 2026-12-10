# Church SMS onboarding runbook

This runbook covers the Phase 7B Twilio setup for U.S. SMS using a church's dedicated long-code or toll-free sender. Long codes use A2P 10DLC registration; toll-free numbers use Twilio Toll-Free verification. It documents manual provider setup and the revisioned operational command. Running the documented `--apply` commands changes the selected Firestore church config; the Phase 7B implementation itself did not change production config, register a Brand/Campaign, submit Toll-Free verification, buy a number, or send a live message.

## 1. Choose the Twilio customer model

Use the Twilio ISV model for customer-owned messaging:

1. Keep WorshipSync's Twilio account as the ISV primary account.
2. Create one Twilio subaccount for each church customer.
3. For a U.S. long code, complete a Secondary Customer Profile and A2P Brand/Campaign under that customer account using the church's true legal/business identity, actual opt-in text, and actual message purposes. The WorshipSync primary ISV profile does not register a church's Brand/Campaign for it.
4. For a U.S./Canada toll-free number, complete Twilio Toll-Free verification for the church's actual identity, opt-in flow, and messaging use case. Wait for Twilio to approve the Toll-Free request before marking that church registration `approved`; a toll-free number does not use A2P 10DLC Brand/Campaign registration.
5. Associate the approved long-code Campaign when applicable. Add only the church's dedicated U.S. sender number to its Messaging Service. Phase 7B verifies a pool of exactly one number.

Twilio's [ISV onboarding guide](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv) describes the parent-account/child-subaccount model and customer profiles. Follow current [A2P 10DLC requirements](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc) for long codes and [Toll-Free Verification requirements](https://help.twilio.com/articles/13264118705051-Required-Information-for-Toll-Free-Verification) for toll-free numbers. Twilio approval requirements and timing are provider-controlled; this runbook makes no approval-time promise.

Phase 7B stores one Messaging Service SID per church. If Twilio requires separate Services/Campaigns for a church's different product use cases, do not reuse an unapproved Campaign or add a second sender to this Service; pause that church's activation until the product configuration supports the required mapping.

## 2. Configure Twilio callbacks and opt-out

Set the church Messaging Service's inbound message webhook to the exact public HTTPS URL in `TWILIO_INBOUND_CALLBACK_URL`, using `POST`. If the Service is configured to defer to the phone-number webhook instead, configure the dedicated number's inbound webhook to the same URL and `POST` method. Phase 7B verification checks the effective inbound URL.

Configure inbound messages on the Messaging Service or its dedicated number to POST to the callback below. If you enable Advanced Opt-Out, set its keywords and customer-facing text to match the church's approved disclosure. Twilio forwards recognized keywords to the configured inbound webhook with `OptOutType` when Advanced Opt-Out is enabled and the service is not set to drop messages. WorshipSync stores a STOP/START consent change when that callback reaches it and returns empty TwiML, so it does not send a second response.

Toll-free STOP and START/UNSTOP also trigger Twilio's non-configurable carrier/network response. Twilio does not recommend Advanced Opt-Out for toll-free: STOP always uses the network message instead of the custom STOP message, while START/UNSTOP may produce both the network message and configured Advanced Opt-Out response. Only START or UNSTOP clears the toll-free network block; YES does not. Twilio's standard STOP handling adds a provider-side block and forwards the inbound message to the configured webhook. WorshipSync can persist its own church-scoped opt-out only after receiving and validating that callback. Its body aliases handle STOP/START even when `OptOutType` is absent. Do not enable Advanced Opt-Out solely to get custom STOP/START replies; do not treat the network response as proof that WorshipSync received the callback. Confirm the callback and church consent state during controlled testing. HELP is not carrier-blocked, and Twilio handles its configured/default response; WorshipSync does not send its own reply.

Set the deployment's public callback values. For Eliathah's production deployment, use these exact apex-host URLs (no `www`):

```text
TWILIO_INBOUND_CALLBACK_URL=https://worshipsync.net/api/webhooks/twilio/sms-inbound
TWILIO_STATUS_CALLBACK_URL=https://worshipsync.net/api/webhooks/twilio/sms-status
```

The status callback URL is passed with each outbound message and can include a signed correlation query. In production, both base URLs must be public HTTPS URLs. Do not derive them from an inbound request's host or forwarded headers.

## 3. Configure deployment credentials

Store these values in the deployment's secret/configuration manager, never in source control or a church config document:

| Variable | Purpose |
| --- | --- |
| `TWILIO_ACCOUNT_SID` | WorshipSync primary ISV account SID used with the parent Auth Token for REST calls |
| `TWILIO_AUTH_TOKEN` | WorshipSync primary account Auth Token; used for parent-authenticated v2010 REST calls and primary-account webhooks, not child Messaging Service API reads |
| `TWILIO_WEBHOOK_AUTH_TOKENS_JSON` | JSON object mapping each registered church subaccount SID to that account's Auth Token, used for signed callbacks and Messaging Service verification |
| `TWILIO_INBOUND_CALLBACK_URL` | Fixed public inbound webhook URL described above |
| `TWILIO_STATUS_CALLBACK_URL` | Fixed public status callback URL described above |

Set these as Heroku Config Vars for the production app, and confirm `NODE_ENV=production`. Keep the existing Firebase Admin variables required by the server and operator CLI (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`) in their approved secret store. `TWILIO_MESSAGING_SERVICE_SID` and a global sender number are not needed: the account, service, and sender come from each church's Firestore document. Leave Eliathah's church-level automatic SMS authorization disabled for this manual readiness test; do not change the server-wide SMS gate as an Eliathah-only step.

Example shape only (replace placeholders; never paste real tokens into docs, shell history, or logs):

```json
{"AC<32-hex-church-subaccount-sid>":["<current-auth-token>","<secondary-auth-token>"]}
```

Each map value may be one token string or an array of up to two tokens for that Account SID. For example, Eliathah's subaccount SID maps to its current Auth Token; during a planned same-account rotation, the value may temporarily be an array of old and new tokens. The map is allow-listed by Account SID. A callback's Account SID is untrusted until the Twilio SDK validates its signature with exactly one configured token for that account. Unknown accounts, more than two candidates, and signatures that match zero or multiple candidates are rejected. For Messaging Service verification, the SDK authenticates directly with the target subaccount SID and one of its mapped tokens; if Twilio rejects the first token for authentication, verification tries the second. The parent `TWILIO_AUTH_TOKEN` is never used to access a child account's Messaging Service. The primary `TWILIO_AUTH_TOKEN` is used only when the target/callback SID exactly equals the primary Account SID. Keep the map in Heroku Config Vars or the approved secret store. Twilio currently documents managed shared webhook keys as its preferred signing setup; this phase implements account Auth Token signing through the Twilio SDK.

For a planned Auth Token rotation, create a Twilio secondary token, stage both the current and secondary token in that same account's map entry, deploy the secret update, promote the secondary token, validate a controlled signed callback, then remove the old token. For the primary account, set `TWILIO_AUTH_TOKEN` to the secondary token before promotion so REST calls already use the credential that will become primary. Twilio documents that a secondary token works alongside the current primary and promotion removes the old primary immediately; follow its [Auth Token rotation guidance](https://help.twilio.com/articles/223136027-How-to-Find-Your-Auth-Token-and-How-to-Change-It). Never try a token mapped to another account or log either token. Managed shared webhook keys are not configured by this phase.

The CLI requires Firebase Admin credentials (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`) with Firestore access. Limit that service account to designated platform operators. Set `PLATFORM_OPERATOR_ID` to a non-secret user or automation identity so the configuration history records a useful actor. This repository does not add a platform-admin role or UI.

## 4. Preview and apply the church configuration

Run from the repository root after Twilio resources, credentials, and callbacks are ready. A `--show` or command without `--apply` is read-only/dry-run. Every write requires the current `--expected-revision`.

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --show
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --twilio-account-sid=<AC...> --messaging-service-sid=<MG...> --sender-phone-number=+1<10-digits> --registration-status=pending
```

Review the dry-run output, then apply with the same expected revision and fields:

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --twilio-account-sid=<AC...> --messaging-service-sid=<MG...> --sender-phone-number=+1<10-digits> --registration-status=pending --apply
```

The initial revision is `0` when no config exists. An identity change increments both `revision` and `configRevision` and clears the previous provider verification. Save the reported `revision` for the next operation.

## 5. Verify and record registration

Before verification, inspect the current Firestore document. If `manualSmsEnabled` is already `true`, disable it using Section 6 and keep Eliathah automatic authorization off until the checks pass. Then run a read-only Twilio relationship check. It uses parent credentials for the v2010 account and number reads, then the target subaccount's Auth Token for Messaging Service and sender-pool reads. It checks account status, sender ownership, service ownership and pool, the effective inbound callback, and the public status callback URL. It does not create, update, or purchase Twilio resources. The subaccount token must be present in `TWILIO_WEBHOOK_AUTH_TOKENS_JSON` for this check.

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --verify
```

Review the output. After Twilio confirms the sender-type-specific registration and number association are approved (A2P 10DLC for a long code, Toll-Free Verification for a toll-free number), apply the verification record and update registration status using the revisions reported by each previous command:

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --verify --apply
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<new-revision> --registration-status=approved --apply
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --show
```

The `approved` value is an operator attestation based on Twilio's registration status; the CLI does not independently claim to fetch Brand/Campaign or Toll-Free Verification approval. The status view should show verified provider relationships and approved registration. Review callback signing credentials and the production server gate separately.

## 6. Enable manual or automatic texting separately

Manual SMS is a separate per-church setting and should be enabled only after provider verification and the applicable registration review. Before applying it, confirm `--show` reports the intended church, Eliathah's dedicated toll-free number, the right subaccount/service, approved registration, a current verification, and `manualSmsEnabled: false`. Then preview and apply using the latest revision:

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --manual-sms-enabled=true
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --manual-sms-enabled=true --apply
```

Automatic SMS is not enabled by this CLI. A church administrator must use the existing scheduling settings to authorize automatic SMS and separately choose each automatic purpose/channel. The deployment's `SCHEDULING_AUTOMATION_SMS_ENABLED` and safe background dispatcher settings remain independent server gates. Each recipient must still pass current church-scoped consent, opt-out, contact, account, purpose, source, preference, and duplicate checks. Turning on manual SMS does not authorize automatic sends, and Twilio registration alone does not imply either one.

To disable Eliathah manual SMS if verification or testing fails, first preview and then apply the per-church change with its current revision:

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<eliathah-church-id> --expected-revision=<current-revision> --manual-sms-enabled=false
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<eliathah-church-id> --expected-revision=<current-revision> --manual-sms-enabled=false --apply
```

Church administrators can review **Church text message setup** in Teams → Schedules. Teams → Members shows each member's current consent state and consent management. The status panel reports no account or Messaging Service SIDs.

## 7. Run a controlled readiness check

1. Confirm `--show` reports the intended church, toll-free number, subaccount, service, approved Toll-Free status, verification, `manualSmsEnabled: true`, and current revision. It must not contain credentials.
2. Confirm the church admin sees the same safe status in Teams > Schedules and a non-admin cannot read the status endpoint.
3. In Teams > Messages, prepare a one-recipient message to a designated test recipient whose phone has current church-scoped opt-in evidence and whose consent covers the message. Review the recipient and exact text; send only after the operator explicitly authorizes this controlled production test. Confirm the delivered/failed status callback updates the matching attempt in message history.
4. Have that test recipient reply `STOP`. Confirm Twilio's toll-free network response and provider block, confirm the inbound callback reaches WorshipSync, and confirm the church-scoped member status becomes opted out. A fresh manual-send review must exclude that recipient; do not submit a send.
5. If testing re-subscription, send `START` or `UNSTOP` from the same recipient and number. Confirm the Twilio network response and that WorshipSync restores consent only when the prior consent record is complete. Do not use `YES` for Toll-Free re-subscription. Test `HELP` only while the recipient is not opted out; confirm Twilio provides its configured help response and WorshipSync sends no duplicate reply or consent mutation.
6. Confirm no other church's sender, configuration, consent, or message history changed, and keep automatic purposes disabled unless separately authorized and explicitly tested.

This code handoff performs no live SMS provider calls. Production registration, settings changes, gate activation, and live sends require their own authorized operational action.

### Eliathah's remaining activation sequence

1. In Heroku Config Vars, confirm the five Twilio variables in Section 3 are set for the production app, with the exact apex callback URLs above and Eliathah's subaccount SID mapped to its current Auth Token in `TWILIO_WEBHOOK_AUTH_TOKENS_JSON`. The deployed production values and Twilio Console callback values were not accessible from this checkout, so an operator must confirm that both sides use the same no-`www` URLs.
2. In Firestore, inspect `churchMessagingConfigs/<eliathah-church-id>`. Confirm `provider: "twilio"`, `twilioAccountSid`, `messagingServiceId`, and `senderPhoneNumber` are Eliathah's values; `registrationStatus: "approved"`; and `manualSmsEnabled: false`. There must be no credentials in the document. Reverify on the deployed code with the command in Section 5 and `--apply`, then confirm the new verification and revision with `--show`.
3. The verification command needs the operator's Firebase Admin variables plus the same Twilio variables, including the child-token JSON map. Run it from the checked-out repository with the designated Firebase IAM identity; `--project-id` must equal `FIREBASE_PROJECT_ID`. No Firestore index, rules change, data migration, or schema migration is required by this correction.
4. Preview and apply `--manual-sms-enabled=true` for Eliathah only, with the latest revision. Do not enable automatic SMS as part of this manual readiness test.
5. Complete the controlled test in Section 7. If any identity, callback, sender-pool, auth, delivery, or STOP-state check fails, set `manualSmsEnabled=false`, leave automatic authorization off, and resolve the failure before re-enabling.

## 8. Usage evidence and reporting

Existing church-scoped message history and `smsDeliveryAttempts` retain each message's accepted/delivered/failed/uncertain outcome and estimated `messageSegmentCount`. Phase 7B adds no aggregate current-period usage panel. Combining purposes and manual/automatic attempts into one period summary requires additional query, pagination, and outcome-classification work, so the broader reporting UI is deferred as requested. Segment counts are estimates for message sizing, not a statement of provider billing.

## References

- [Twilio ISV onboarding architecture](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv)
- [Twilio ISV onboarding API walkthrough](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv-api)
- [Twilio A2P 10DLC registration requirements](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc)
- [Messaging Service inbound configuration and sender pool](https://www.twilio.com/docs/messaging/api/service-resource)
- [Messaging Service message sender behavior](https://www.twilio.com/docs/messaging/api/message-resource)
- [Twilio webhook signature validation](https://www.twilio.com/docs/usage/security)
- [Twilio webhook shared keys](https://www.twilio.com/docs/usage/webhooks/webhooks-security)
- [Twilio Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out)
