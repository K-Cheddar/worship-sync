# Phase 4 outline synchronization implementation report

**Status:** Implemented on `in-progress` from `bbb9aa10`; verification is listed below. No production database was used or mutated.

## 1. Credits publication race

The interleaving is real: local/remote PouchDB freshness checks happen before the Firebase publication commit, so a Controller that passed the check can pause while another Controller saves and publishes newer credits. A replication fence only says the first Controller's own synchronization session is still valid; it does not order publications across devices.

Publication now reserves a monotonically increasing ticket in a Realtime Database transaction at the church's `credits` parent before checking PouchDB freshness. The later transaction updates `publishedList` only when its ticket is newer than `publishedSequence`. Thus, when A reserves first and pauses, B receives the larger ticket and can publish; A's late commit is rejected. Sequence allocation and publication preserve sibling fields, and consumers still read `credits/publishedList` as the same array. Clearing the active outline reserves and publishes an empty array through the same ordering path. Existing outline, session, database, live-replication, active-controller and presentation-write guards remain in place.

The regression test uses two independent local PouchDB replicas plus a deterministic model of Firebase's serialized transaction callback to reproduce A's successful freshness check, B's save/replication/publication, and A's late commit. It proves the stale ticket cannot replace B's list. It does **not** connect to a Firebase emulator or production RTDB, so transaction callback ordering and deployed rules remain deployment checks. The repository contains no RTDB rules file. Verify that current rules allow authorized clients to read and transact at the `credits` parent while preserving the presentation-write boundary. A legacy application client that still writes `publishedList` without participating in the sequence protocol can publish after a newer client; mixed-version writes are outside this ordering guarantee.

## 2. Confirmed outline architecture problems

The prior implementation had a large application-managed historical revision workflow: it fetched conflict leaves and revision bodies, inspected revision ancestry, reconstructed concurrent moves, attached persisted move markers, and could reconcile/retire branches during ordinary outline work. This duplicated PouchDB's normal winning-revision and replication behavior. The source and previous tests confirm those paths existed; they do not prove a specific historical production warning was caused by them. No production incident was independently reproduced.

The outline's ordered `items` and `overlays` fields share one document revision. Concurrent independent field writes therefore can produce a PouchDB revision conflict even when their fields do not overlap. That is a real persistence boundary, addressed with latest-winner reads and bounded retries. A save based on a stale Redux snapshot could also overwrite unrelated current rows; the simplified writer now replays the still-pending intention against the current winner. A genuine overlap on the same current row or moving a row that has been deleted remains a focused conflict.

## 3. Before and after

| Concern | Before Phase 4 | After Phase 4 |
| --- | --- | --- |
| Saved outline authority | Winner plus app-inspected historical conflict branches | PouchDB's normal winning document |
| Ordinary outline read | Winner and, in conflict cases, graph/branch reads | `db.get(id)` for the selected winner |
| Pending item save | Complex branch-aware reconciliation and retirement paths | Read winner, replay the still-pending intention, compare, then put only if changed |
| Stale `_rev` | Multiple app-level revision branches and graph recovery | At most four read/put attempts on 409 |
| Incoming updates | Multiple lifecycle and revision-specific paths | Shared per-database content feed invalidates; selected Controller rereads winner with session and generation checks |
| Receiver behavior | Some reconciliation paths could make a received update participate in save/review decisions | Received projections do not authorize writes; only an authored pending intention or explicit retry can do so |
| Offline commits on separate replicas | Application attempted historical reconciliation in ordinary paths | Native PouchDB winner; losing leaf remains recoverable and no merge is promised |
| Save failure | Draft/error state was entangled with conflict handling | Pending authored draft remains owned by its outline, with separate retry UI for ordinary failures |

When the selected outline document is deleted, the Controller clears stale saved item and overlay membership if no local draft is pending. It reports the deletion and does not create a replacement document. If an authored draft is pending, it remains visible with a recovery message.

## 4. Removed and simplified code

- Replaced the 812-line `persistServiceListField.ts` graph-aware workflow with a 201-line winning-document writer.
- Removed the `reconcileConcurrentOutlineMoves` loading/reconciliation path and revision-token orchestration from the Controller lifecycle.
- Removed graph inspection, historical branch review/retirement state, and pending revision-resolution state from the item-list slice and persistence listeners.
- Replaced the former cross-device test set that asserted graph reconciliation/retirement with focused winner, intention replay, retained-leaf, and conflict tests.
- Consolidated selected-outline invalidation onto the existing shared item-cache feed; no additional outline changes feed was added.
- Kept the focused current-edit conflict component. Ordinary save failure now has its own retained draft and Retry action.

The main additional code is a church-wide credits publication sequence and outline save-error/deletion feedback. The credits sequence is needed to close a real cross-controller race; retry and deletion feedback keep drafts and saved state understandable without reopening graph processing.

## 5. Retained safeguards

- Stable `listId` occurrence IDs preserve intentional duplicate songs/items.
- Anchor-based move intents replay only while that local intention remains pending.
- Replay filters rows against the winner, so a stale move cannot restore a remotely deleted row.
- Unrelated current row fields, insertions, document metadata, service-plan bindings, and independent overlay ordering are preserved.
- Same-field incompatibilities retain the local draft and request focused review; conflict resolution is scoped to the current winner.
- No-op writes do not update `updatedAt`; actual changed item saves clear the obsolete move marker and update audit metadata.
- Retries are bounded at four attempts; same-field persistence remains serialized and stale asynchronous completions remain scoped to the owning outline/session.
- An incoming document projection cannot create authored persistence. Authored edits, undo/redo, retained intentions and explicit retry retain write ownership.
- PouchDB's losing leaves are not deleted, tombstoned, purged, or retired by ordinary editing.
- Active outline and live presentation state remain separate from selected-outline saved content.

## 6. Updated conflict policy

1. A normal incoming saved update is an invalidation; reread and project the current winner.
2. A local 409 is a bounded retry against the current winner, not a historical conflict review.
3. Historical competing leaves are retained and do not block normal editing.
4. A collision against an unsaved current authored intention can open focused review and preserves that intention.
5. Independent offline commits on disconnected replicas follow the native PouchDB winner. The loser remains a branch for separate maintenance/recovery; automatic merge is not promised.

## 7. Size and persistence measurements

Production source line counts at the starting commit and current working tree:

| Module | At `bbb9aa10` | Current | Change |
| --- | ---: | ---: | ---: |
| `persistServiceListField.ts` | 812 | 200 | -612 |
| `itemListSlice.ts` | 1,116 | 908 | -208 |
| `store.ts` | 6,964 | 6,971 | +7 |
| `useControllerPageLifecycle.ts` | 1,264 | 1,280 | +16 |
| **These four modules total** | **10,156** | **9,359** | **-797 (-7.8%)** |
| `creditsPublication.ts` | 35 | 114 | +79 |
| `controllerInfo.tsx` | 2,534 | 2,534 | 0 |

In current deterministic tests, an ordinary changed winner edit performs one current-document read and one put; an unchanged edit performs one read and zero puts. A retained-leaf edit performs exactly one normal `get`, one `put`, and zero `remove` calls; its losing leaf remains present. A permanent 409 retries four reads and four puts before surfacing the error. The shared-feed lifecycle test observes one live changes feed and no receiver-side outline put. Independent offline branch convergence retains one losing leaf in the exercised PouchDB scenario.

The previous graph code could read revision bodies and inspect conflict leaves; the current tests assert there is no historical read in ordinary saves. We did not instrument a baseline build to produce comparable prior runtime read/write counts, latency, Redux update counts, replicated revision totals, or a production conflict-prompt rate. Those metrics are not claimed as measured improvements. Module line counts and the explicit current read/write assertions are the reproducible comparisons available here.

## 8. Real-replica regression evidence

Disposable PouchDB replicas cover: editing with a retained historical leaf; native winner convergence with a retained offline loser; replay over a received insertion while preserving remote metadata; peer deletion during local reorder without restoring the row; duplicate occurrences and independent additions; same-field unsaved collision without a put; and independent item/overlay field updates. Focused Controller tests cover shared-feed projection and deletion handling. These are local disposable databases; no production DB was inspected.

## 9. Limitations and deployment checks

- Before deployment, verify RTDB rules for parent transactions at `credits`; the repo does not contain these rules. Confirm all active publisher versions use sequence ordering during rollout.
- No Firebase emulator/auth integration test was run. The cross-device ordering test exercises PouchDB replicas and the transaction-value protocol deterministically.
- Historical losing branches are retained but Phase 4 adds no Controller recovery browser; recovery is a separate maintenance workflow.
- Failed, uncommitted Redux drafts are session-local and can be lost if the process exits before PouchDB accepts a write. Once committed locally, offline data remains in PouchDB and can replicate later.
- The native winner policy deliberately does not merge independently committed offline branches.
- Shared outline registries remain a separate synchronization surface and can still have their own revision/queue complexity.

## 10. Phase 5 recommendation: outline registries

Keep Phase 5 scoped to the shared outline registry (the list of outline identities and metadata), not to a broader outline-content or legacy-song redesign. Audit its ownership, same-document write paths, duplicate/missing outline behavior, retry queue, navigation effects, and service-plan bindings. Reuse the current content projection/session safeguards where they fit. Preserve the Phase 4 boundary: PouchDB selects saved content winners; the app protects explicit pending intentions and ordered fields.

## Verification

Verification on November 30, 2026: TypeScript (`npm.cmd run type-check --prefix client`) passed; strict lint (`npm.cmd run lint:check --prefix client`, `--max-warnings 0`) passed; `git diff --check` passed. The selected regression runs passed **25 suites and 609 tests**, covering the Controller lifecycle, cross-device outline replicas, PouchDB conflict safety, credits, Redux/store, item cache, overlays, service planning, and Phase 2–3 item-storage behavior. After the final deleted-document read guard, the Controller lifecycle suite was rerun: 45 tests passed. No production build was run.
