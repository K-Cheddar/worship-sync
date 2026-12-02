# Phase 5 — Outline registry and synchronization efficiency

**Implementation status:** Complete. Local verification passed. Firebase transaction behavior was verified with a deterministic transaction model because this repository has no Realtime Database emulator or RTDB rules file.

## 1. Automatic credits synchronization

The active credits projection already filters unrelated document changes and compares visible credits before notifying its publisher. A notification is produced for an initial active projection, a changed visible list, an active-outline change, or the post-reconnect republish. Selecting another outline for editing, changing hidden content without changing the visible list, and unrelated content updates do not notify the publisher.

Before Phase 5, every publisher notification reserved a church-wide sequence ticket before checking the local and remote PouchDB winners. An unchanged list then committed a second transaction to advance publication metadata even though `publishedList` did not change.

The publisher now reads `/credits` once and compares its authoritative `publishedList` and sequence fields before reserving a ticket. Equality skips the transactions and PouchDB freshness reads. A changed list still reserves its ticket before verifying the local and remote winners, then commits through the existing transaction protocol. A sequence gap still reserves and commits a newer ticket even when the list matches, so a delayed publisher with an older ticket cannot win. There is no client-side last-published cache; reconnect reads Firebase and repairs an outdated value.

### Instrumented counts

The efficiency test runs six unchanged attempts across two idle PouchDB replicas, with a mocked Firebase `get` and transaction implementation and real disposable PouchDB replicas. “Writes” below count committed RTDB transactions, including sequence and publication metadata changes.

| Six unchanged attempts | Before | After |
| --- | ---: | ---: |
| Publication attempts | 6 | 6 |
| Firebase reads | 0 | 6 |
| Transaction invocations | 12 | 0 |
| Committed transactions / Firebase writes | 12 | 0 |
| Sequence allocations | 6 | 0 |
| Publication metadata changes | 6 | 0 |
| `publishedList` changes | 0 | 0 |
| Local Pouch `allDocs` reads | 24 | 0 |
| Remote Pouch replica `allDocs` reads | 12 | 0 |

The previous path used two transactions and six Pouch reads per attempt. The new path adds one RTDB read per attempt to avoid those writes. A changed or outdated list takes one read and two committed transactions: one sequence reservation and one publication commit. The test confirms an outdated reconnect repairs the list, a saved visible edit publishes automatically, and an outstanding sequence gap is fenced without changing the list.

These are deterministic model counts, not measurements against Firebase Realtime Database. No RTDB emulator is configured. The public `credits/publishedList` shape and existing credits display consumers are unchanged.

## 2. Overlay membership persistence

The previous overlay writer received the full desired ID array and replaced the latest winning document field with that snapshot. If another controller's addition had replicated before the save, a stale array could remove that compatible addition.

Overlay state now captures the saved membership baseline per outline. The save replays explicit removals, local additions, and local ordering through the existing ordered-ID utility against the latest PouchDB winner. A missing baseline member is treated as a peer deletion and cannot be reintroduced by a stale reorder. Existing IDs use the received row content; overlay documents and service `items` remain separate fields. The writer skips an unchanged membership, retries the latest winner on bounded 409 conflicts, and advances the baseline from the exact saved document. Pending membership stays attached to its outline through navigation, and a completed earlier local save becomes the baseline for a queued replacement.

Real disposable PouchDB tests verified:

- A adds C, then B removes A after receiving A's save: the result is B and C.
- A peer reorder is retained when another controller adds an overlay: B, A, D, C.
- A peer move and deletion are retained when the pending save arrives: C, A, with the deleted ID absent.
- An unchanged membership leaves the document update sequence unchanged.
- A disconnected edit follows native PouchDB winner selection; no automatic offline-branch merge is claimed.

The existing service-list 409, independent item-field, undo/redo, and outgoing-outline ownership tests also pass.

## 3. Outline registry findings and lifecycle

`ItemLists` had overlapping startup responsibilities. Client hydration could read conflict metadata, seed the same default registry on multiple replicas after pull, and create an empty auxiliary outline as a side effect of opening that scope. The picker also maintained its own processed and pending revision sets around BroadcastChannel/updater notifications. Those paths could create competing revisions and duplicated authority tracking.

The shared registry is now read from PouchDB's winning document with ordinary `get("ItemLists")`. Startup and passive navigation never create a registry or outline, update audit fields, or activate the selected outline. A missing registry remains read-only during hydration. A user-authored outline addition may create a truly absent registry after its detail save; a PouchDB tombstone is detected and left deleted.

New churches receive the initial outline detail followed by the registry through server-side CouchDB provisioning before the Firestore church and membership become available. The operation verifies already completed steps on retry, uses create-only document writes, and fails when an existing document differs. This keeps legitimate initial church setup while removing client-side multi-replica seeding.

The picker subscribes to the application's existing per-database content changes feed. Feed, updater, and compatibility BroadcastChannel notifications invalidate the registry view; the picker rereads PouchDB's winner. Generation checks discard delayed reads, revision equality skips duplicate processing, and duplicate Redux projections return without replacing state. The existing PouchDB feed remains the only feed; no additional changes feed was added.

The selected outline remains operator-local and scope-specific. The active outline remains the church-wide value changed through the existing activation action or deletion fallback. Selecting an outline does not create a shared registry write or activate it.

### Before and after startup flow

| Lifecycle | Before | After |
| --- | --- | --- |
| New church | Each client could seed outline detail and registry after pull | Server provisions detail then registry before church access |
| Existing church startup | Client read could inspect conflicts and repair/seed the registry | Read only the winning document; a missing registry stays absent |
| Empty auxiliary scope | Opening the scope created an outline | Empty scope remains empty until **Add New Service** |
| Incoming registry update | Notification revision tracking plus direct registry reads | Existing shared-feed invalidation, then one current-winner read |
| Local selection | Stored separately from active state | Same local selection and shared activation responsibilities |

## 4. Registry and replica measurements

Disposable PouchDB replicas reproduced the old idle-startup behavior: two devices independently wrote the same initial registry with different timestamps, and replication produced two live `ItemLists` leaves. With the new passive loader, two missing-registry replicas perform one ordinary read apiece, write zero application documents, replicate zero documents, and leave the shared registry missing.

For the provisioned case, two clients pull the same initial winner. Sequential independent outline additions preserve both entries and leave one live registry leaf. Replaying an unchanged intent leaves `_rev` and `update_seq` unchanged. A delayed local reorder after a peer deletion saves the remaining order without restoring the removed outline. A replicated registry tombstone reads as missing to hydration, but a delayed rename is rejected with PouchDB's `reason: "deleted"` and creates no new registry revision. Historical losing leaves remain intact in the existing historical-branch regression.

The replica tests use `pouchdb-browser`, IndexedDB test storage, and actual PouchDB replication. They do not use a hosted production CouchDB. Server provisioning tests mock CouchDB HTTP responses, including the partial-write retry path.

## 5. Simplification and code size

Removed the client `loadOrCreateItemListsDoc` registry seeding/repair path, the bootstrap default-outline detail writer, the post-load auxiliary outline creation effect, and the picker’s processed/pending revision-set tracker. Registry invalidations now reuse the content feed already started by the shared provider. Credits publication avoids sequence and metadata transactions for equal shared content. Existing registry persistence and queue behavior were retained rather than replaced.

The 12 changed production source files, counted as whole files against commit `2d0b51e`, total **21,923 lines before** and **22,029 after** (**+106 net**). The picker shrank by 64 lines and bootstrap docs by 66. The net increase is mainly the server-side initial provisioning path (+86 lines), ordered overlay mutation and owner baseline, read invalidation generations, and the necessary publisher equality/sequence-gap guard. This adds explicit ownership checks while removing more duplicate initialization and revision bookkeeping.

No historical conflict scanning or retirement was added. PouchDB's current winner, the existing bounded registry queue, account/database ownership, pending-save recovery, and compatibility broadcasts remain in place.

## 6. Verification

Final focused client verification passed: 14 suites, 117 tests covering credits publication/projection, registry bootstrap and queue, PouchDB replicas, overlay membership, item-list state, and service-list persistence. The complete store test file also passed: 1 suite, 252 tests, including the regression that saves an overlay membership edit, then verifies Undo and Redo persist from the latest acknowledged baseline. Additional targeted runs passed: 26 store persistence/registry tests; 47 controller and credits consumer tests; 37 outline conflict/switching regressions; and 167 service-planning/controller tests.

Server verification passed: 33 tests across CouchDB content provisioning and auth lifecycle. `npm run type-check`, `npm run lint:check`, and `git diff --check` passed. No production build was run.

The RTDB transaction behavior above is deterministic model testing only. This repository has a Firestore emulator configuration but no RTDB emulator, database rules file, or RTDB connection in the test suite.

## 7. Remaining deployment checks

Verify before rollout:

- RTDB parent rules allow the existing transaction at `/credits` for the intended controller permissions.
- Mixed-version publishers and previously installed PWAs cannot reintroduce stale live credits after the current client deploys.
- New-church CouchDB provisioning succeeds against the deployed CouchDB HTTP configuration and permissions.
- Physical controller/projector/monitor devices and production Electron profiles retain their existing display and local communication behavior.
- Production-load RTDB reads, transactions, and synchronization latency match the modeled reductions.

No deployed Firebase rules or production database contents were changed or inspected.

## 8. Phase 6 recommendation

Keep legacy songs and Song V2 as a separate investigation. Start with document ownership, existing creator and migration paths, local/remote winner behavior, and read-only audit evidence. Apply explicit current-winner mutations only where an observed persistence race justifies them. Do not extend the outline membership policy into song conflict resolution by analogy alone.
