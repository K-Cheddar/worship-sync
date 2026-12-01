import isEqual from "lodash/isEqual";
import { get, ref, runTransaction, type Database } from "firebase/database";
import type PouchDB from "pouchdb-browser";
import type { CreditsInfo } from "../types";
import { getChurchDataPath } from "./firebasePaths";
import {
  creditsPublicationSnapshotsEqual,
  readCreditsPublicationSnapshot,
} from "../store/creditsProjection";

/**
 * A Firebase publication may proceed only when its projected snapshot still
 * matches the local winner and the current CouchDB winner for that outline.
 */
export async function isCreditsPublicationFresh(
  localDb: PouchDB.Database,
  remoteDb: PouchDB.Database,
  outlineId: string,
  projectedCredits: CreditsInfo[],
): Promise<boolean> {
  const local = await readCreditsPublicationSnapshot(localDb, outlineId);
  const remote = await readCreditsPublicationSnapshot(remoteDb, outlineId);
  const latestLocal = await readCreditsPublicationSnapshot(localDb, outlineId);
  return creditsPublicationSnapshotsEqual(local, remote) &&
    creditsPublicationSnapshotsEqual(local, latestLocal) &&
    isEqual(projectedCredits, remote.list.filter((credit) => !credit.hidden));
}

type CreditsPublicationState = Record<string, unknown> & {
  publicationSequence?: number;
  publishedSequence?: number;
  publishedList?: CreditsInfo[];
};

const publicationState = (value: unknown): CreditsPublicationState =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as CreditsPublicationState
    : {};

const sequenceNumber = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Read the shared value before reserving a ticket. This is deliberately a
 * read, not a local publication cache: it also detects stale Firebase state
 * after reconnect. */
export async function readCreditsPublicationState(
  firebase: Database,
  churchId: string,
): Promise<CreditsPublicationState> {
  const snapshot = await get(ref(firebase, getChurchDataPath(churchId, "credits")));
  return publicationState(snapshot.val());
}

/** A no-op is safe only when no allocated ticket is still unpublished. In
 * that case there cannot be an older verified commit waiting to overwrite the
 * matching list. A sequence gap means a new ticket must fence that attempt. */
export function creditsPublicationNeedsWrite(
  current: unknown,
  published: CreditsInfo[],
): boolean {
  const state = publicationState(current);
  const hasEquivalentEmptyList = published.length === 0 &&
    (state.publishedList === undefined || state.publishedList === null);
  const listMatches = hasEquivalentEmptyList ||
    (Array.isArray(state.publishedList) && isEqual(state.publishedList, published));
  return !listMatches ||
    sequenceNumber(state.publicationSequence) !== sequenceNumber(state.publishedSequence);
}

/** Allocate a church-wide ticket before checking PouchDB freshness. RTDB
 * serializes this transaction across independent Controllers, so a later
 * publication attempt receives a greater ticket without using client time or
 * PouchDB revision strings. */
export function creditsPublicationSequenceTransactionValue(
  current: unknown,
  isCurrent: () => boolean,
): CreditsPublicationState | undefined {
  if (!isCurrent()) return undefined;
  const state = publicationState(current);
  const next = Math.max(
    sequenceNumber(state.publicationSequence),
    sequenceNumber(state.publishedSequence),
  ) + 1;
  if (!Number.isSafeInteger(next)) return undefined;
  return { ...state, publicationSequence: next };
}

/** Firebase may invoke this callback again after transaction retries. */
export function creditsPublicationTransactionValue(
  current: unknown,
  published: CreditsInfo[],
  sequence: number,
  isCurrent: () => boolean,
): CreditsPublicationState | undefined {
  if (!isCurrent() || !Number.isSafeInteger(sequence) || sequence <= 0) return undefined;
  const state = publicationState(current);
  if (sequence <= sequenceNumber(state.publishedSequence)) return undefined;
  if (sequence === sequenceNumber(state.publishedSequence) && isEqual(state.publishedList, published)) return undefined;
  return { ...state, publishedList: published, publishedSequence: sequence };
}

export async function allocateCreditsPublicationSequence(
  firebase: Database,
  churchId: string,
  isCurrent: () => boolean,
): Promise<number | undefined> {
  const result = await runTransaction(
    ref(firebase, getChurchDataPath(churchId, "credits")),
    (current: unknown) => creditsPublicationSequenceTransactionValue(current, isCurrent),
  );
  if (!result.committed || !isCurrent()) return;
  const sequence = publicationState(result.snapshot.val()).publicationSequence;
  return typeof sequence === "number" && Number.isSafeInteger(sequence) && sequence > 0
    ? sequence
    : undefined;
}

export async function commitCreditsPublication(
  firebase: Database,
  churchId: string,
  sequence: number,
  published: CreditsInfo[],
  isCurrent: () => boolean,
): Promise<boolean> {
  const result = await runTransaction(
    ref(firebase, getChurchDataPath(churchId, "credits")),
    (current: unknown) => creditsPublicationTransactionValue(current, published, sequence, isCurrent),
  );
  return result.committed && isCurrent();
}

/** Read the shared value first to avoid needless writes. For changed content
 * the ticket still precedes winner verification, preserving cross-controller
 * ordering for attempts already in flight. */
export async function publishCreditsListIfNeeded(
  firebase: Database,
  churchId: string,
  published: CreditsInfo[],
  isCurrent: () => boolean,
  isFresh: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  const state = await readCreditsPublicationState(firebase, churchId);
  if (!isCurrent()) return false;
  if (!creditsPublicationNeedsWrite(state, published)) return true;
  const sequence = await allocateCreditsPublicationSequence(firebase, churchId, isCurrent);
  if (!sequence || !isCurrent()) return false;
  if (!(await isFresh()) || !isCurrent()) return false;
  return commitCreditsPublication(firebase, churchId, sequence, published, isCurrent);
}

export const publishOrderedCreditsList = publishCreditsListIfNeeded;
