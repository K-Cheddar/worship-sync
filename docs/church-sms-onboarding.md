# Church SMS onboarding runbook

This runbook covers the Phase 7B Twilio setup for U.S. long-code SMS using A2P 10DLC. It documents manual provider setup and the revisioned operational command. Running the documented `--apply` commands changes the selected Firestore church config; the Phase 7B implementation itself did not change production config, register a Brand/Campaign, buy a number, or send a live message.

## 1. Choose the Twilio customer model

Use the Twilio ISV model for customer-owned messaging:

1. Keep WorshipSync's Twilio account as the ISV primary account.
2. Create one Twilio subaccount for each church customer.
3. For each church, complete a Secondary Customer Profile and A2P Brand/Campaign under that customer account using the church's true legal/business identity, actual opt-in text, and actual message purposes. The WorshipSync primary ISV profile does not register a church's Brand/Campaign for it.
4. Use a campaign whose approved use case and sample messages accurately cover the SMS purposes the church will use. Wait for Twilio approval before marking the church registration `approved`.
5. Associate that approved Campaign with the church Messaging Service. Add only the church's dedicated U.S. sender number to its Messaging Service. Phase 7B verifies a pool of exactly one number.

Twilio's [ISV onboarding guide](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv) describes the parent-account/child-subaccount model and customer profiles. Follow the current [A2P 10DLC requirements](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc) for registration, campaign and number association. Twilio approval requirements and timing are provider-controlled; this runbook makes no approval-time promise.

Phase 7B stores one Messaging Service SID per church. If Twilio requires separate Services/Campaigns for the church's different product use cases, do not reuse an unapproved Campaign or add a second sender to this Service; pause that church's activation until the product configuration supports the required mapping.

## 2. Configure Twilio callbacks and opt-out

Set the church Messaging Service's inbound message webhook to the exact public HTTPS URL in `TWILIO_INBOUND_CALLBACK_URL`, using `POST`. If the Service is configured to use the phone-number webhook instead, configure the dedicated number's inbound webhook to the same URL and `POST` method. Phase 7B verification checks the effective inbound URL.

Set the Messaging Service's Advanced Opt-Out keywords and customer-facing response text for STOP, START, and HELP according to the church's approved campaign and consent disclosure. Twilio sends the keyword response when it recognizes an `OptOutType`; WorshipSync stores the church-and-phone consent change and returns empty TwiML to avoid sending a duplicate response. Without Advanced Opt-Out, WorshipSync still recognizes the supported STOP/START/HELP body aliases but cannot use Twilio's service-level automatic response behavior.

Set the deployment's public callback values:

```text
TWILIO_INBOUND_CALLBACK_URL=https://<public-host>/api/webhooks/twilio/sms-inbound
TWILIO_STATUS_CALLBACK_URL=https://<public-host>/api/webhooks/twilio/sms-status
```

The status callback URL is passed with each outbound message and can include a signed correlation query. In production, both base URLs must be public HTTPS URLs. Do not derive them from an inbound request's host or forwarded headers.

## 3. Configure deployment credentials

Store these values in the deployment's secret/configuration manager, never in source control or a church config document:

| Variable | Purpose |
| --- | --- |
| `TWILIO_ACCOUNT_SID` | WorshipSync primary ISV account SID used with the parent Auth Token for REST calls |
| `TWILIO_AUTH_TOKEN` | WorshipSync primary account Auth Token; used for REST calls and primary-account webhook validation |
| `TWILIO_WEBHOOK_AUTH_TOKENS_JSON` | JSON object mapping each registered church subaccount SID to that account's Auth Token, used only to validate signed callbacks |
| `TWILIO_INBOUND_CALLBACK_URL` | Fixed public inbound webhook URL described above |
| `TWILIO_STATUS_CALLBACK_URL` | Fixed public status callback URL described above |

Example shape only (replace placeholders; never paste real tokens into docs, shell history, or logs):

```json
{"AC<32-hex-church-subaccount-sid>":["<current-auth-token>","<secondary-auth-token>"]}
```

Each map value may be one token string or an array of up to two tokens for that Account SID. The map is allow-listed by Account SID. A request's Account SID is untrusted until the Twilio SDK validates the signature with exactly one configured token for that account. Unknown accounts, more than two candidates, and signatures that match zero or multiple candidates are rejected. The primary `TWILIO_AUTH_TOKEN` is not used for a child account callback unless that callback's Account SID exactly equals the primary Account SID. Keep the map in the hosting provider's secret store. Twilio currently documents managed shared webhook keys as its preferred signing setup; this phase implements account Auth Token signing through the Twilio SDK.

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

First run a read-only Twilio relationship check. It fetches account status, the sender's account assignment, the Messaging Service's account and sender pool, the effective inbound callback, and the public status callback configuration. It does not create, update, or purchase Twilio resources.

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --verify
```

Review the output. After Twilio confirms the church's Brand/Campaign and number association are approved, apply the verification record and update registration status using the revisions reported by each previous command:

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --verify --apply
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<new-revision> --registration-status=approved --apply
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --show
```

The `approved` value is an operator attestation based on Twilio's registration status; the CLI does not independently claim to fetch Brand/Campaign approval. The status view should show verified provider relationships and approved registration. Review callback signing credentials and the production server gate separately.

## 6. Enable manual or automatic texting separately

Manual SMS is a separate per-church setting and should be enabled only after provider configuration and registration review:

```powershell
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --manual-sms-enabled=true
node .\scripts\church-messaging-config.mjs --project-id=<project-id> --church-id=<church-id> --expected-revision=<current-revision> --manual-sms-enabled=true --apply
```

Automatic SMS is not enabled by this CLI. A church administrator must use the existing scheduling settings to authorize automatic SMS and separately choose each automatic purpose/channel. The deployment's `SCHEDULING_AUTOMATION_SMS_ENABLED` and safe background dispatcher settings remain independent server gates. Each recipient must still pass current church-scoped consent, opt-out, contact, account, purpose, source, preference, and duplicate checks. Turning on manual SMS does not authorize automatic sends, and Twilio registration alone does not imply either one.

Church administrators can review **Church text message setup** in Teams → Schedules. Teams → Members shows each member's current consent state and consent management. The status panel reports no account or Messaging Service SIDs.

## 7. Run a controlled readiness check

1. Confirm `--show` reports the intended church, number, registration, verification, and current revision without credentials.
2. Confirm the church admin sees the same safe status in Teams → Schedules and a non-admin cannot read the status endpoint.
3. Confirm STOP, START, and HELP behavior against the church's configured Messaging Service with approved test recipients and consent records. STOP must persist for that church and number; HELP must not change consent; START can restore only recorded prior consent.
4. Confirm a manual message can be reviewed without a provider call, then use a dedicated approved test destination if a real send is intentionally authorized. Do not use volunteer rosters as provider test destinations.
5. Confirm automated purposes remain off unless separately authorized, selected, server-gated, and explicitly tested with dedicated recipients.

This code handoff performs no live SMS provider calls. Production registration, settings changes, gate activation, and live sends require their own authorized operational action.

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
