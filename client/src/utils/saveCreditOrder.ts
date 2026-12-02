import isEqual from "lodash/isEqual";
import { getCreditsDocId, type DBCredits } from "../types";
import { applyOrderedIdMoves } from "./applyOrderedIdMoves";
import { isPouchConflict } from "./persistOverlayDoc";

const pending = new WeakMap<PouchDB.Database, Map<string, Promise<DBCredits | undefined>>>();

export type CreditOrderMutation = {
  before: string[];
  intended: string[];
  baselineWasStarter?: boolean;
  writeOutcome?: { value?: "not_committed" | "uncertain" };
};

/** Serialize local edit intentions, then rebase each on the winning revision at write time. */
export function saveCreditOrder(
  db: PouchDB.Database,
  outlineId: string,
  before: string[],
  intended: string[],
  baselineWasStarter = false,
  canCommit: () => boolean = () => true,
): Promise<DBCredits | undefined> {
  return saveCreditOrderMutations(db, outlineId, [{
    before,
    intended,
    baselineWasStarter,
  }], canCommit);
}

/** Replay ordered mutations in authored order and commit only their final result.
 * A newer edit can therefore correct an earlier failed or uncertain write in
 * the same document without emitting each obsolete intermediate ordering. */
export function saveCreditOrderMutations(
  db: PouchDB.Database,
  outlineId: string,
  mutations: readonly CreditOrderMutation[],
  canCommit: () => boolean = () => true,
): Promise<DBCredits | undefined> {
  const id = getCreditsDocId(outlineId);
  const save = async () => {
    const replay: CreditOrderMutation[] = [];
    for (const mutation of mutations) {
      const previous = replay[replay.length - 1];
      if (previous?.writeOutcome?.value === "not_committed" &&
          isEqual(previous.before, mutation.intended) &&
          isEqual(previous.intended, mutation.before)) {
        replay.pop();
      } else {
        replay.push(mutation);
      }
    }
    if (!replay.length) return;
    for (let attempt = 0; ; attempt++) {
      if (!canCommit()) return;
      let existing: DBCredits | undefined;
      try {
        existing = await db.get<DBCredits>(id);
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
      }
      let creditIds = existing?.creditIds ?? [];
      for (const mutation of replay) {
        const { before, intended, baselineWasStarter = false } = mutation;
        if (isEqual(creditIds, intended)) continue;
        const retained = creditIds.filter(key => !before.includes(key) || intended.includes(key));
        const added = intended.filter(key =>
          (baselineWasStarter || !before.includes(key)) && !retained.includes(key),
        );
        creditIds = applyOrderedIdMoves(before, intended, [...retained, ...added]);
      }
      if (isEqual(existing?.creditIds ?? [], creditIds)) return;
      const now = new Date().toISOString();
      const doc = { ...(existing ?? { _id: id, docType: "credits" as const, outlineId, createdAt: now }),
        creditIds, updatedAt: now };
      try {
        if (!canCommit()) return;
        const { rev } = await db.put(doc);
        return { ...doc, _rev: rev };
      } catch (error) {
        if (isPouchConflict(error) && attempt < 2) continue;
        let outcome: "not_committed" | "uncertain" = isPouchConflict(error)
          ? "not_committed" : "uncertain";
        if (!isPouchConflict(error)) {
          try {
            const latest = await db.get<DBCredits>(id);
            if (latest._rev === existing?._rev) outcome = "not_committed";
          } catch (readError) {
            if (!existing && (readError as { status?: number }).status === 404) outcome = "not_committed";
          }
        }
        replay.forEach(mutation => {
          if (mutation.writeOutcome) mutation.writeOutcome.value = outcome;
        });
        throw error;
      }
    }
  };
  const databaseQueue = pending.get(db) ?? new Map<string, Promise<DBCredits | undefined>>();
  const next = (databaseQueue.get(id) ?? Promise.resolve()).then(save, save);
  databaseQueue.set(id, next);
  pending.set(db, databaseQueue);
  const release = () => {
    if (databaseQueue.get(id) !== next) return;
    databaseQueue.delete(id);
    if (databaseQueue.size === 0) pending.delete(db);
  };
  void next.then(release, release);
  return next;
}
