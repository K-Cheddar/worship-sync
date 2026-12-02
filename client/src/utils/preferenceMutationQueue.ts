import type PouchDB from "pouchdb-browser";
import type { PreferenceMutationValues } from "./persistPreferenceMutation";

export type PreferenceMutationSection =
  | "preferences"
  | "quickLinks"
  | "monitorSettings"
  | "monitorSettingsFirebase";

export type PendingPreferenceMutation = {
  sequence: number;
  values: PreferenceMutationValues;
};

type QueuedMutation = PendingPreferenceMutation & {
  remaining: Set<PreferenceMutationSection>;
};

type ChurchMutations = Map<string, QueuedMutation[]>;
type SessionMutations = Map<symbol | null, ChurchMutations>;

const pendingByDatabase = new WeakMap<PouchDB.Database, SessionMutations>();
let nextSequence = 0;

const churchKey = (churchId: string | undefined) => churchId ?? "local";

const sectionsFor = (values: PreferenceMutationValues): PreferenceMutationSection[] =>
  (Object.keys(values) as PreferenceMutationSection[]).filter((section) =>
    values[section] !== undefined,
  );

function getChurchQueue(
  database: PouchDB.Database,
  sessionToken: symbol | null,
  churchId: string | undefined,
  create: boolean,
): QueuedMutation[] | undefined {
  let sessions = pendingByDatabase.get(database);
  if (!sessions && create) {
    sessions = new Map();
    pendingByDatabase.set(database, sessions);
  }
  let churches = sessions?.get(sessionToken);
  if (!churches && create) {
    churches = new Map();
    sessions?.set(sessionToken, churches);
  }
  const key = churchKey(churchId);
  let queue = churches?.get(key);
  if (!queue && create) {
    queue = [];
    churches?.set(key, queue);
  }
  return queue;
}

/** Retain authored preference intent until each corresponding document commits. */
export function enqueuePreferenceMutation(
  database: PouchDB.Database,
  sessionToken: symbol | null,
  churchId: string | undefined,
  values: PreferenceMutationValues,
): number {
  const sequence = ++nextSequence;
  getChurchQueue(database, sessionToken, churchId, true)!.push({
    sequence,
    values,
    remaining: new Set(sectionsFor(values)),
  });
  return sequence;
}

/** Read only the currently uncommitted authored intentions for this owner. */
export function getPendingPreferenceMutations(
  database: PouchDB.Database,
  sessionToken: symbol | null,
  churchId: string | undefined,
): PendingPreferenceMutation[] {
  return (getChurchQueue(database, sessionToken, churchId, false) ?? []).map(
    ({ sequence, values, remaining }) => ({
      sequence,
      values: Object.fromEntries(
        [...remaining].map((section) => [section, values[section]]),
      ) as PreferenceMutationValues,
    }),
  );
}

/** Acknowledge one settings document without discarding newer or failed work. */
export function acknowledgePreferenceMutations(
  database: PouchDB.Database,
  sessionToken: symbol | null,
  churchId: string | undefined,
  sequences: readonly number[],
  section: PreferenceMutationSection,
): void {
  const queue = getChurchQueue(database, sessionToken, churchId, false);
  if (!queue?.length || !sequences.length) return;
  const acknowledged = new Set(sequences);
  for (const mutation of queue) {
    if (acknowledged.has(mutation.sequence)) mutation.remaining.delete(section);
  }
  const retained = queue.filter((mutation) => mutation.remaining.size > 0);
  const sessions = pendingByDatabase.get(database);
  const churches = sessions?.get(sessionToken);
  const key = churchKey(churchId);
  if (retained.length) churches?.set(key, retained);
  else churches?.delete(key);
  if (churches?.size === 0) sessions?.delete(sessionToken);
  if (sessions?.size === 0) pendingByDatabase.delete(database);
}
