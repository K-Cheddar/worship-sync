import isEqual from "lodash/isEqual";
import type PouchDB from "pouchdb-browser";
import type { CreditsInfo } from "../types";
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

/** Firebase may invoke this callback again after retries or reconnection. */
export function creditsPublicationTransactionValue(
  current: unknown,
  published: CreditsInfo[],
  isCurrent: () => boolean,
): CreditsInfo[] | undefined {
  if (!isCurrent() || isEqual(current, published)) return undefined;
  return published;
}
