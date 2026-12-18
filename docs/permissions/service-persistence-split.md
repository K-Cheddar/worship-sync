# Service persistence split

## Approved outcome

The current request (AUTH-002C final closeout, 2026-12-07) approves separating
Services planning authority from Controller runtime authority in RTDB. The
application keeps its existing composed `ServiceTime[]` model. The data split
is behind that model and does not change service plans' Firestore persistence.

## Field ownership

Ownership follows the editor that actually changes a field:

| Fields | Owner | Evidence and storage |
| --- | --- | --- |
| `id`, `name`, `timerType`, `reccurence`, `time`, `dateTimeISO`, `dayOfWeek`, `daysOfWeek`, `startDateISO`, `endDateISO`, `ordinal`, `weekday`, `createdAt`, `archivedAt` | Services planning | Created and edited in Teams > Services. Stored in `data/serviceDefinitions/{serviceId}`. These fields are the minimum operational schedule information used by countdown and current-service consumers. |
| `positionRequirements`, `defaultPlanTemplateId`, `planningCenterServiceTypeId`, `serviceGroupId` | Services planning | Edited by the Services manager for team scheduling, plan-template selection, Planning Center association, and combined-service behavior. Stored in the more restricted `data/servicePlanningDetails/{serviceId}` path. Paired displays do not need these values. |
| `overrideDateTimeISO` | Controller runtime | Adjusted and cleared by the Controller's Service Times `TimeAdjuster`; it changes the live countdown target and expires independently of the recurring schedule. Stored in `data/serviceRuntime/{serviceId}` and bound to the service definition generation. |
| `color`, `background`, `position`, `nameFontSize`, `timeFontSize`, `shouldShowName` | Controller runtime | Edited by “Update Service Timer Appearance” in the Controller's Service Times overlay. The Services manager preserves these values but does not edit them. Stored in `data/serviceRuntime/{serviceId}`. |
| `updatedAt` | Derived domain metadata | The writer stamps planning or runtime metadata in its own record. A composed `ServiceTime.updatedAt` is the newest domain timestamp; client input does not choose it. |
| `revision`, `generation`, tombstone metadata | Persistence protocol | Server-rule checked per-record concurrency and lifecycle metadata. Never accepted from the UI model. |

## RTDB layout and read projections

- `data/serviceDefinitions/{serviceId}` holds the operational schedule core
  above, keyed by the existing stable ID.
- `data/servicePlanningDetails/{serviceId}` holds the restricted planning
  associations above, keyed by the same ID.
- `data/serviceRuntime/{serviceId}` holds countdown appearance and live timing.
- `data/servicePersistence/protocolVersion` is absent for legacy mode and is
  set to `1` only by the controlled migration after parity verification.
- A display-bound principal reads only the operational definition core and
  runtime fields needed to render countdowns. It cannot read planning details
  or write any of the three service paths.
- Controllers and Services readers compose authorized records by service ID.
  Services-only readers can perform planning writes without Controller
  authority; Controller runtime operators can perform runtime writes without
  Services edit authority.

The Firebase baseline remains unchanged. Candidate rules are the development
and staging policy until a separate production release approval.

## Compatibility authority

Clients use `data/services` while `protocolVersion` is absent. Once the marker
is `1`, compatible clients stop reading and writing that path and use the
separated records. There is no dual-write period. Candidate rules deny legacy
reads and writes after the marker is set; old clients therefore need to be
upgraded before cutover. The legacy path is retained as an immutable recovery
snapshot, not as an alternate authority.

The migration and rollback sequence is in
[the service persistence migration runbook](service-persistence-migration-runbook.md).
