# Phase 3D: Automatic Availability Reminders and Leader Summaries

Phase 3D completes automatic availability collection with three email purposes: initial requests, nonresponder reminders, and leader response summaries. It reuses the scheduling processor, Firestore notification intents, Resend sender, claim leases, provider idempotency keys, and result aggregation. Automatic SMS, draft schedule generation, Auto-fill, and publication remain out of scope. Schedule publication stays manual.

## Activation and catch-up

Automatic email requires all of these gates: the church automation master switch, automatic availability email in church settings, an enabled team scope, the server `SCHEDULING_AUTOMATION_EMAIL_ENABLED=true` gate, and configured Resend credentials. The current settings UI remains revision-safe. Enabling delivery records `availabilityEmailDeliveryActivatedAt`.

An action whose planned delivery time is at or after that activation boundary can receive an automatic authorization. An open request or notification action scheduled before the boundary is held for one-time administrator catch-up authorization. The saved cycle timeline offers **Authorize catch-up** for that specific action only. The server requires an active church administrator, current enabled gates, a matching active form, a still-open response window, and the same durable action/form association. Each authorization is recorded on that action. Accepted provider operations retain their deterministic identity and never replay.

Disabling email pauses pending and retryable actions. It does not erase action authorization or retry timestamps. Re-enabling delivery does not authorize an unrelated historical action; work resumes automatically only when that exact action already has authorization or is a future action eligible under the new activation boundary. Legacy reminder/summary actions are automatically restored only when their saved result records the old `notification_delivery_disabled` reason. Other historical actions remain held for explicit catch-up or review.

## Reminder eligibility and timing

The reminder uses the saved cycle's `followUpAfterDays` value as a full elapsed interval after the initial email's provider-acceptance time. A pending initial send delays the reminder until its state is known. An uncertain initial result is not evidence of non-delivery: that volunteer is not reminded and the action requires review. A definitive initial failure is not treated as an accepted request.

Only a current, nonrevoked personalized recipient in the saved team's form scope can be considered. The recipient must still be unanswered, have an eligible email address and active membership when linked to an account, and permit the `availabilityRequests` category. An `applied` submission is a response even when every availability answer is unavailable. The responder and submission are checked again immediately before dispatch; definitively unsent reminders are suppressed if the volunteer responds in the meantime.

If a late initial acceptance leaves less than the full configured interval before the response window expires, the reminder is skipped. No reminder is sent after the form closes, the deadline expires, or the team/form scope becomes invalid. The reminder uses the existing WorshipSync transactional layout and the volunteer's existing personalized response link.

## Leader summary eligibility and counts

The summary is sent to active, reachable church administrators and active managers with explicit edit scope for the relevant team. Accounts are deduplicated by user ID, and each recipient's `scheduleResponses` preference and current account email are checked. This cycle summary follows the Phase 3D request's administrator exception; routine team response digests continue to follow the explicit team-lead recipient contract.

Counts come from the current form recipient roster after checking the team's current scope and excluding revoked, archived, or otherwise ineligible recipients. Volunteer IDs and applied submission metadata are deduplicated. `Responses outstanding` is eligible volunteers requested minus applied responses; an unavailable response is still a response. A missing or mismatched submission record is surfaced for review: reminders exclude that recipient, and the summary action pauses before creating intents so it cannot send an uncertain count. The email includes the response and preparation deadlines and links to the authenticated Teams workspace. It includes no volunteer bearer link. A summary is informational only and does not modify responses, create schedules, run Auto-fill, or publish assignments. If no leader has an eligible preference and contact, the action records a meaningful skipped result.

## Durable queries and delivery evidence

Every email purpose has a distinct deterministic identity. The sender creates and claims intents transactionally, uses the existing provider idempotency key, keeps safe retries within the provider window, holds uncertain outcomes for review, and dispatches in bounded batches of 50 with bounded concurrency. Intent history is paginated and queried by church, cycle, form, purpose, email channel, and state. A purpose's history therefore cannot exhaust another purpose's query. The matching composite index is defined in `firestore.indexes.json`.

Historical SMS intents without a `channel` field remain untouched and are excluded from these email-purpose queries. Manual SMS, consent, STOP handling, and existing message history do not change. Provider acceptance is recorded as acceptance evidence only; it does not establish inbox delivery.

Dry-run previews do not create cycles, forms, recipients, credentials, intents, claims, or provider calls. They show current saved-cycle reminder and summary eligibility when a form exists, and explain that future-cycle responses are not known before the initial form is created. `--execute` may prepare forms and recipients but does not call the provider. `--live` is the only processor mode that can dispatch email, and it still requires all current settings and server gates.

## Controlled demo and emergency stop

Use a dedicated demo church and team with a current open availability form, test-only volunteer addresses, and active test accounts. Start the Firestore emulator and use the integration fixture's controlled provider; it returns stable acceptance IDs and makes no network email calls. Run the scoped `--dry-run`, then `--execute`, inspect the persisted cycle/form/recipients, and only then use `--live` against that demo scope. The tests use deterministic processor clocks to exercise acceptance intervals and deadlines.

To stop new automated sends, disable **Automatic availability email** in the church scheduling panel. Disabling the church automation master also stops scheduling actions. Setting `SCHEDULING_AUTOMATION_EMAIL_ENABLED=false` and restarting the server is an independent emergency gate. An email request already in flight may finish; the durable intent records acceptance or holds an uncertain outcome. Do not enable production delivery or deploy indexes as part of a demo.

Focused emulator command:

```powershell
npx --yes firebase-tools@14.4.0 emulators:exec --only firestore --project demo-worshipsync "node --import tsx --test --test-reporter=spec server/schedulingAvailabilityEmailIntegration.firestore.test.js server/schedulingAutomationProcessor.firestore.test.js"
```

The 53-recipient integration regression verifies one form, 53 personalized recipients, 52 accepted initial emails, the 50-recipient continuation, stable credentials, and obsolete-intent suppression. The extended controlled-provider scenario covers authoritative responses, all-unavailable responses, response suppression immediately before dispatch, interval timing, no-response deadline protections, reminders, leader preferences/authorization/counts/links, concurrent repeat safety, and more than 500 unrelated channel-less SMS rows. Emulator results must be reported from an actual run; a skipped test is not integration verification.
