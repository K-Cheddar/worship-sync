# Phase 6 implementation report

**Branch:** `in-progress`  
**Baseline:** `99b9a62`  
**Status:** Implementation complete; targeted verification passed. The exhaustive failure, replica, and UI matrices requested for Phase 6E were not all run; see limitations below.

## Phase 6A — Focused Phase 5 stabilization

### Firebase credits

Before the fix, `creditsPublicationNeedsWrite` required `publishedList` to be an array. When the desired list was empty and RTDB returned a missing or null value, every idle synchronization could allocate a sequence and commit publication metadata. The comparator now treats missing/null as equivalent to an intentionally empty desired list, while a real empty array remains supported. A malformed nonempty value still needs correction. Sequence-gap fencing remains in place so a delayed older publication cannot replace a newer clear.

The regression tests model Firebase's missing/null empty-value semantics. After the fix, six idle/reconnect attempts performed no transactions or writes; clearing a nonempty list still publishes once. The automatic credits workflow and payload contract are unchanged. `firebase.json` has a Firestore emulator but no RTDB emulator, so SDK/emulator behavior was not exercised.

### New church content provisioning

The server creates the CouchDB database and provisions `New Outline` and `ItemLists` before the Firestore transaction exposes a church and root membership. The helper now compares default initial content while ignoring only `createdAt` and `updatedAt`; it leaves already-created documents and their revisions intact. Different existing content fails closed, protecting operator-authored content. Ordinary login and hydration do not invoke this provisioner.

The helper-level timestamp retry defect is fixed. End-to-end request recovery is still limited: `createChurchWithRootAdmin` generates a new church ID per request. A failure before the Firestore transaction can leave an unexposed partial database, and retry provisions under another ID. If Firestore commits but the response is lost, retry sees the active membership and returns 409 rather than replaying the original result. Concurrent Firestore-backed requests cannot create duplicate visible memberships, but a losing request may leave an unexposed CouchDB database. The non-Firestore fallback is read-then-write and is not proven safe for overlapping requests. No automatic database deletion or request-idempotency redesign was added. There is no end-to-end church-create failure-injection test in this run.

## Legacy song persistence findings and changes

The lifecycle audit covered creation/import/duplication and deletion paths, the store persistence listener, editor autosave, arrangement and formatting edits, undo/redo state flow, audio/attachment saves, item-cache synchronization, library selectors, and migration boundaries. Existing specialized creation, deletion, import, and migration behavior remains in place. This phase changed the ordinary legacy save path and one stale-baseline editor path; it did not broaden migration or production rollout.

`saveSong` now derives intended authored field changes from the caller's baseline and applies only those changes to the current PouchDB winner. It preserves compatible peer fields, skips an intention already present without producing a revision or audit-only mutation, retries bounded local revision races, refuses to recreate a deleted song, and checks that a Song V2 root has not taken ownership before and immediately before writing the legacy document. Overlapping edits to the same authored fields raise a focused 409 conflict with the conflicting field names.

The service-plan lyrics editor previously reloaded the latest song and passed that fresh value as the save baseline. That made a peer's intervening edit appear to be the user's original state, so a later autosave could silently overwrite it. It now passes the exact editor baseline; compatible peer edits are retained, while overlapping edits reach the focused recovery path. The redundant reload is removed. A legacy audio-plus-autosave case now acknowledges the already-saved title without a duplicate write.

Incoming store changes remain hydration/cache updates, not permission to write back. Explicit field-specific operations (audio, local image references, service links, and section edits) continue to build a current document and call the save helper with their intended patch. Song V2 migration continues to own migrated songs; stale legacy updates cannot make a migrated song authoritative again. The tests cover the changed baseline/no-op/race/delete cases, but do not constitute a complete matrix for every legacy editor action across two live replicas.

## Song V2 document ownership and consistency

Song V2 remains a multi-document format:

| Document | Owns |
| --- | --- |
| Root song | Song identity and metadata, ordered arrangement IDs, selected arrangement, and root-level compatibility/ownership state |
| Arrangement | Arrangement identity, formatted lyrics, song order, monitor layout, and ordered slide IDs |
| Slide | Slide identity and authored boxes, background, and slide media/attachment references |

Creation writes child documents before publishing references and creates the root last. Saves add children before publishing references; removals update references before child cleanup. A snapshot loads the winning root and only its referenced arrangements/slides, then validates ownership, IDs, references, and required-child presence. Root-last publication and the reference graph protect against exposing a root that points to children that have not yet been written. PouchDB does not provide a transaction across these documents: there is no generation marker guaranteeing an atomic remote snapshot. Missing or invalid required children remain an error/recovery condition rather than being assembled into an apparently valid song.

The user edit path remains: editor draft → owner/session-guarded durable recovery checkpoint → validated current snapshot → targeted child/arrangement writes and required root publication → shared local changes feed/cache invalidation → PouchDB replication → receiver hydrates the winning referenced snapshot → editor acknowledges the saved intention. Recovery records are scoped to the original authorized database/song and retain resumable partial intent. Permissions, ownership/session checks, migrations, attachments, deletion records, and recovery cleanup remain separate responsibilities; they are not historical branch merging.

## Complexity classification and decisions

| Category | Mechanism | Phase 6 decision and protection |
| --- | --- | --- |
| 1. Multi-document consistency | Root/arrangement/slide ownership, stable IDs, ordered references, codec validation, child-before-reference/root-last writes | Retained. Protects coherent referenced snapshots; covered by writer and real-replica tests. |
| 2. Partial-write recovery | Durable autosave journal, checkpoints, resume/replay, recovery cleanup | Retained. Protects work across interruption/restart; covered by existing recovery tests. |
| 3. Current unsaved intentions | Baseline-to-draft diff, bounded retries, already-applied detection, overlap recovery | Retained and narrowed to authored content. Protects meaningful edits without merging arbitrary history. |
| 4. Migration/compatibility | Legacy/V2 ownership checks, migration records and source preservation | Retained. No new migration or production rollout. |
| 5. Permissions/ownership | Database, account/church, session and owner guards | Retained. Prevents stale async work or recovery from crossing ownership boundaries. |
| 6. Sophisticated collaborative merging | Ancestor reconstruction, historical branch comparison, branch-aware merge/review dialog | Removed from ordinary song loading/editing. It was used to inspect and reconcile losing revision trees; that scenario is now handled by PouchDB's winner plus retained leaves, while active draft overlap and snapshot validity remain protected separately. |
| 7. Redundant with PouchDB | Reading every `_conflicts` leaf/revision during normal snapshot load | Removed. Ordinary load now reads the winning root and keyed referenced children. Historical leaves are not required to construct a valid current snapshot. |
| 8. Obsolete in normal editing | Reconciliation writes and losing-leaf retirement initiated by routine loading | Removed. Historical losing content remains retained; normal edit does not clean it up. No production branch purge or revision-limit change was made. |

Confirmed problems were the legacy stale-baseline overwrite risk, unnecessary historical revision reads and review/reconciliation paths on valid Song V2 snapshots, and redundant UI/store state dedicated to those branch reviews. A valid winner with a referenced/validated child graph now opens normally even if historical leaves remain. A required child that has not arrived, an invalid graph, an interrupted save, a deleted song, or an overlapping current draft remains a distinct consistency or recovery case.

Removed production modules include `songV2ReplicationConflicts.ts` (688 lines), `SongV2ConflictReviewDialog.tsx` (727 lines), and `buildSongV2ConflictDiffModel.ts` (887 lines), along with their branch-comparison tests and old reconciliation-focused test cases. Store/editor conflict state and actions were simplified. The existing shared `itemCacheSync` feed, coalescing, selector invalidation, migration behavior, durable recovery, and compatibility broadcasts remain. The removed dialog was specific to historical branch review; focused recovery for current draft overlap remains.

## Conflict policy after Phase 6

| Situation | Behavior |
| --- | --- |
| Valid current snapshot with historical losing branches | Open and edit the PouchDB winning referenced snapshot; leave historical leaves intact. |
| Independent edits to different slide documents | Replication preserves each document's winning result; the tested distinct-slide edits both appear on both replicas. |
| Same slide has competing offline leaves | Use the current winner; retain the other leaf. Do not claim an automatic merge. A subsequent edit to another slide remains possible. |
| Peer already saved the same authored intention | Acknowledge it without a duplicate authored write. |
| Peer changed an unrelated authored field | Preserve the compatible field during save. |
| Peer changed a field with an active unsaved draft | Keep focused overlap recovery for that current draft. |
| Required child is missing or graph is invalid | Do not treat independent winners as a valid song; preserve existing validation/recovery behavior. |
| Interrupted multi-document save | Resume/recover through the durable journal. |
| Song deleted remotely | A stale save does not recreate it. |

## Measurements and before/after flow

The real IndexedDB PouchDB replica regression instruments a current valid song with a retained same-slide losing leaf. Opening its snapshot used **1 root `get` and 2 keyed `allDocs` calls** (arrangements and slides). Editing a different slide using that loaded snapshot added **1 `put` for the edited slide**, with no additional `get`/`allDocs`, no historical revision read, and no `remove`. The test confirms the losing leaf remains present. This is a measured ordinary load-and-save case, not an average across all workflows.

The previous loader's branch-enabled source path performed additional revision-body reads for losing leaves; eliminating that path removes the read by construction. An older verification document recorded 13 `get`, 11 `allDocs`, 6 `put`, and 5 `remove` for a broad reproduction and 2/4/4/0 for its old merge workflow. Those workflows are not an apples-to-apples Phase 6 baseline and are retained only as historical measurements in `song-v2-concurrent-editing-verification.md`.

For a selected 12-file production-source boundary—the three removed modules plus `songPersistence.ts`, `songV2Writer.ts`, `songV2AuthoredContent.ts`, `store.ts`, `controllerItemSelection.ts`, `itemSlice.ts`, `types.ts`, `SlideEditor.tsx`, and `Controller/Item.tsx`—line counts changed from **15,363 to 12,432 (−2,931 lines)**. This is not a whole-application size claim. The full diff shows 827 insertions and 5,682 deletions, including tests and documentation; test count/size is not used as proof of architectural simplification.

Before Phase 6, a valid song load could inspect historical losing branches, open review UI, reconcile or retire branches, and then hydrate. Ordinary sync could trigger branch-oriented state and writes. After Phase 6, PouchDB selects document winners; WorshipSync validates the current root/reference graph, records explicit authored intent, writes only affected content, retains durable partial-save recovery, and uses the existing shared notification/cache path. No second changes feed was introduced.

## Verification results

- Focused persistence/editor/store/credits set: **10 suites, 451 tests passed**.
- Broader cache, library, editor, controller, audio, resources, display, and credits set after the baseline fix: **17 suites, 340 tests passed**.
- Real IndexedDB PouchDB replica suite covers independent edits on different slides and same-slide competing leaves followed by an edit on another slide. The replicas use actual PouchDB replication.
- `songV2Writer.indexedDb.test.ts` also exercises real PouchDB documents for partial slide failures, lost write acknowledgment, retry without rewriting committed slides, root-publication failure/retry, cleanup retry, stale deletion, and field/document-level overlap. `itemCacheSync.pouch.test.ts` covers arrangement-before-root arrival and database/church switch guards. These are focused cases, not the complete requested cross-product matrix.
- Server auth lifecycle, CouchDB provisioning, audio storage/upload guard, and Song V2 migration suites: **221 tests passed across 90 top-level tests**.
- Client TypeScript `type-check`: passed.
- Client strict ESLint (`lint:check`, zero warnings): passed.
- `git diff --check`: passed (Git emitted only LF-to-CRLF working-copy notices).

## Remaining limitations and Phase 7 recommendations

The full Phase 6E matrix was not run. In particular, this verification does not measure every formatting mode, apply-to-all formatting, lyric-driven slide regeneration, different-arrangement commits across independent replicas, repeated idle controllers, two-song replica isolation, replication interruption, every durable-recovery failure point, navigation/account/church switching during each write stage, memory, or timing. Existing unit/recovery tests cover parts of these behaviors, but the new real-replica suite contains two scenarios rather than the entire requested matrix. The exact replica operation count above is one measured case.

No production build, manual Electron/OBS session, RTDB emulator test, end-to-end church provisioning fault-injection matrix, deployment, or production database operation was performed. No production migration is required or authorized by this phase. The existing schema, account/church isolation, migration markers, and recovery records remain in place. Church request-level idempotency and non-transactional fallback concurrency require a separately scoped design.

For Phase 7, add controlled real-replica tests for arrangements, formatting/lyrics, replicated root/child ordering, duplicate notifications, and two-song/controller isolation; inject interruption at each journal/write/acknowledgment boundary and account/church switch; and record operation counters for those workflows. Add a staging/manual UI pass for display and recovery. If atomic multi-document remote snapshots beyond root-last/reference validation are required, design that separately because a stronger generation protocol changes the storage contract. Church provisioning request idempotency should also be handled as its own durable identity/checkpoint design.
