# Credits persistence and synchronization pilot

## Confirmed findings

- The former editor hydration and active-outline publication paths could both call `ensureCreditsIndexDoc`. A local 409 prevented a duplicate creation in a shared database. Independent replicas could each create an empty index with different audit timestamps, then retain both live leaves after replication. This mechanism is reproducible. The history of the reported 175 live leaves is unknown.
- Credits consumed the initial local reads, replication `updater` events, delayed BroadcastChannel bodies, and the results of reconnect pulls. An incoming index could mix row bodies from the event with winners from PouchDB. Standalone incoming rows dispatched the same action used by typed edits. The broad Redux credits listener could publish Firebase as a result. A row-only event did not by itself write the index when the ordered IDs matched.
- The row component published optimistic Redux updates on a separate timer from its PouchDB saves. Blur and the save timer could overlap. The row writer set `updatedAt` and wrote even when the supplied fields were unchanged. The row removal path wrote the index and then dispatched an action eligible for a second index save. The existing order writer usually skipped that second write when the first saved the intended order.
- Revision generation tracked by `creditVersions.ts` could discard a valid winner after a longer branch was deleted. It could also accept an equal-generation losing branch and did not protect an asynchronous index read across outline changes. Native winning reads and the local feed now provide revision identity and notification order.
- Credits generation already persisted individual generated fields, used stable IDs for new schedule entries, and acknowledged creation after the row and index committed. The prior acknowledgement reused the same Redux add action as an unsaved list edit. Generation could also create an empty index revision immediately before appending the first credit.

## Flow

| Stage | Before | Pilot |
| --- | --- | --- |
| Open an outline | The page ensured an index, read rows and history, then subscribed to multiple sources. | The content database provider projects the selected outline and active outline through the item cache's existing local feed. Absent indexes display virtual starter rows. Saved empty or deleted indexes display an empty list. |
| Edit a row | Independent Redux and PouchDB timers drove preview and persistence. | The row keeps edited fields and their baseline in a scoped draft. A single debounced commit reads the current winner, saves the authored fields, and acknowledges the result. A genuine overlapping edit keeps the draft available for explicit retry. |
| Edit membership or order | Some workflows wrote the index directly and then dispatched an ordinary list action. | Add, remove, generation, reorder, and undo/redo each have one index intent. The existing order writer applies the delta to current membership and retries local 409s. Directly saved actions acknowledge the result. |
| Receive local or replicated changes | The editor could apply proposed bodies from replication and broadcasts. | PouchDB applies revisions and emits its current winners. Credit projections skip duplicate winners and reject results from superseded outlines or sessions. A numeric local feed sequence lets row updates use feed bodies after an atomic keyed snapshot. Membership changes and adapters without a comparable sequence use winning reads. |
| Publish live credits | Editor hydration, Redux updates, and active-outline handling could all publish. | The active outline's saved projection updates the local live mirror and deliberately publishes visible changes to Firebase for authorized controller sessions. Scene and schedule settings retain their own authored Firebase writes. Reconnect still triggers the existing pull for other routes and consumers. |

The pilot keeps the existing schema, CouchDB/PouchDB replication, display subscribers, order rebasing, generation rules, legacy import compatibility, and offline local writes. Initial content and Bible batch sizes, bounded replication processing, item-cache startup, Song V2 compatibility, and diagnostics retain their production configuration. Writes already accepted for an originating outline stay bound to its database. A retired session cannot project its reads or publish through the new session.

## Conflict policy and reusable mutation pattern

Use the native winner as saved content. A stale `_rev` on a local put gets a bounded read/apply/compare retry. Historical competing leaves remain available to maintenance. A saved update touching a different field can flow through an active edit. A saved update touching the same edited field is compared with the draft's baseline and intended value. The operator can keep typing or explicitly save their edit where necessary. A physically deleted row is never recreated by a stale patch.

The reusable pattern is a small writer such as `putCreditDoc` or `saveCreditOrder`. Capture the author, database, document identity, baseline, and intended fields or ordered operations. Read the current winner, apply just those fields or operations, compare content, and put with the current revision. Stamp audit fields only after deciding there is an authored change. Bound 409 retries. Report a commit or retain the intention with a retry affordance. Let the feed project the result to other consumers. Multi-document work should publish the collection index or manifest last and resume after durable steps.

## Disposable measurements

The PouchDB 9 tests use independent databases that actually replicate over their local IndexedDB adapters. Writes count document update sequences, excluding replication checkpoints. Counts below exclude fixture seeding and, for a single row edit, any separate authored history suggestion.

| Scenario | Authored mutations | Local document writes | Replicated document writes | Live leaves |
| --- | ---: | ---: | ---: | ---: |
| Former empty index initialization on two idle replicas | 0 | 2 redundant | 2 | 2 |
| Pilot idle replicas with repeated outline navigation | 0 | 0 | 0 | 0 for the absent index |
| One offline row edit, then reconnect | 1 | 1 | 1 | 1 on row and index |
| Former row saver given unchanged text | 0 new | 1 redundant audit write | 1 | 1 |
| Repeat unchanged row and resync | 0 new | 0 | 0 | 1 |
| Two concurrent same-field edits on independent replicas | 2 | 2 | 2 | 2, retained through a later compatible edit |
| Pending edit racing a peer on a shared local database | 2 | 2, plus one rejected 409 | Not applicable | 1 |
| Regeneration repeated with identical derived content | 1 change | 1 | Not measured | 1 |

The controlled old initializer uses the same production helper and different audit times. It reproduces one mechanism for unnecessary branching. Authentic multi-device edits can still create branches during partitioned operation. No production database or historical revision was modified for these measurements.

## Deployment and verification boundaries

- Browser tabs within an origin/profile and Electron windows with the same persistent partition can share IndexedDB. The storage-sharing harness uses Chromium and Electron with real IndexedDB, and checks that isolated storage does not receive the native event. Installed PWAs should be exercised in the deployed browser/profile. Physical devices, independent installation profiles, and independent Electron user-data directories rely on native CouchDB replication. The production Electron app uses a single-instance lock for its default profile. Future Capacitor adapters still need their own storage and recovery validation.
- Outbound credits compatibility broadcasts remain for older windows/clients. The new credits projection never trusts a broadcast body. The general BroadcastChannel also still serves other content and live window paths.
- Uncommitted manual drafts are scoped to the current application session. If a peer removes a row with an outstanding draft, the editor keeps a copyable draft outside the saved list. A process restart ends in-memory draft recovery.
- The replica measurements exercise the local feed, winner projection, dirty-field retries, tombstones, scope changes, and online/offline behavior with disposable data. Deployment should confirm service-time performance, installed PWA scope, and live Firebase role behavior with the supported account types and devices.

## Priority for subsequent consolidation

| Priority and area | Remove or simplify after verification | Reuse and preserve |
| --- | --- | --- |
| 1. Preferences and settings | Replace raw replicated/broadcast preference bodies in `useControllerPageLifecycle` with saved projections. Audit broad Redux predicates and legacy combined-doc echoes. | Keep the split document ownership, per-field mutation intent, permission checks, device-local preferences, and Firebase live settings boundaries. |
| 2. Overlays | Separate remote hydration from authored overlay saves. Compare normalized intended fields before audit/put and replace document broadcasts after platform checks. | Extend `persistExistingOverlayDoc`'s bounded retries and audit policy. Keep live overlay actions, timing, history, outline membership, and Firebase behavior. |
| 3. Custom items | Remove parallel projections and blanket history-based conflict checks where production cases permit. | Reuse `itemCacheSync`, protected drafts, baseline-aware compatible edits, bounded 409 retry, and the current explicit review/recovery UI for incompatible work. |
| 4. Service outlines | Trace raw updater/broadcast payloads and reduce eager graph reads and duplicate save paths. Limit `persistServiceListField` graph review to meaningful active-edit overlap. | Preserve stable row IDs, operation/anchor replay, service-plan ownership, independent metadata, ordered removal, and durable interrupted saves. |
| 5. Outline registries | Replace duplicated reconnect and external payload apply paths for registry content. Avoid unconditional registry rewrites on navigation. | Preserve active versus selected outline, creation/deletion semantics, registry ordering, ownership guards, and live activation publication. |
| 6. Legacy songs | Retire raw document bodies where the library already has a winning projection and eliminate same-content writes. | Keep lyric and arrangement semantics, attachments, known offline recovery, and the V1-to-V2 authority rules. |
| 7. Song V2 | Phase 6 removed ordinary historical-leaf inspection, lyric/layout branch merging, saved-version review UI, and automatic branch retirement. Current winning snapshots follow and validate their manifests; same-document authored overlap and durable partial-save recovery remain. | Preserve `songV2Writer` root-last publication, child-reference validation, attachments, deletion/tombstone policy, owner-scoped durable autosave recovery, monitor-specific rules, and compatibility. See `docs/phase-6-implementation-report.md` for real-replica evidence and remaining limits. |
| 8. Other PouchDB content | Inventory media metadata, templates, history, and remaining Redux save listeners for unnecessary writes and direct replicated-body apply paths. | Keep permissions, attachment ownership, timers and other live Firebase state, tombstones, and document-specific multi-write ordering. Reuse one scoped local feed where storage is shared. |

For each follow-on, compare authored mutations, redundant writes, replicated revisions, and live leaves before removing the old paths. Keep maintenance of historical branches a separate operation.
