import type { AppDispatch, RootState } from "../store/store";
import {
  mergeVisibleCreditsIntoHistory,
  initiateCreditsHistory,
} from "../store/creditsSlice";
import { appendCreditHistoryLines } from "./dbUtils";
import { getCreditDocId, type CreditsInfo, type DBCredit } from "../types";

type CreditsDb = Parameters<typeof appendCreditHistoryLines>[0];

async function flushCreditsHistoryFromRows(
  dispatch: AppDispatch,
  getState: () => RootState,
  db: CreditsDb | undefined,
  visible: CreditsInfo[],
  canCommit: () => boolean,
): Promise<void> {
  if (!canCommit()) return;
  const prevHistory = getState().undoable.present.credits.creditsHistory ?? {};
  const merged = mergeVisibleCreditsIntoHistory(prevHistory, visible);
  const uniqueHeadings = [
    ...new Set(visible.map((credit) => credit.heading.trim()).filter(Boolean)),
  ];
  const headingsToSave = uniqueHeadings.filter(
    (heading) => JSON.stringify(merged[heading]) !== JSON.stringify(prevHistory[heading]),
  );

  if (headingsToSave.length === 0) return;
  dispatch(initiateCreditsHistory(merged));
  if (!db) return;
  try {
    const additions = Object.fromEntries(headingsToSave.map((heading) => [
      heading,
      merged[heading].filter((line) => !(prevHistory[heading] ?? []).includes(line)),
    ]));
    await appendCreditHistoryLines(db, additions, headingsToSave, canCommit);
  } catch (error) {
    console.error("appendCreditHistoryLines failed", error);
  }
}

/**
 * Merge explicitly edited visible rows into `creditsHistory` and persist
 * changed history headings to Pouch. Call after the credits `list` reflects the latest edits
 * (e.g. heading/text blur on a credit row).
 */
export async function flushCreditsHistoryFromLatestList(
  dispatch: AppDispatch,
  getState: () => RootState,
  db: CreditsDb | undefined,
  creditId?: string,
  canCommit: () => boolean = () => true,
): Promise<void> {
  const credits = getState().undoable.present.credits;
  if (!credits.isInitialized || !canCommit()) return;
  const visible = credits.list.filter(c => !c.hidden && (!creditId || c.id === creditId));
  await flushCreditsHistoryFromRows(dispatch, getState, db, visible, canCommit);
}

/** Append suggestions from a row saved by an outline-scoped credit edit. */
export async function flushCreditsHistoryFromSavedRow(
  dispatch: AppDispatch,
  getState: () => RootState,
  db: CreditsDb | undefined,
  outlineId: string,
  savedRow: DBCredit,
  canCommit: () => boolean = () => true,
): Promise<void> {
  if (
    savedRow.outlineId !== outlineId ||
    savedRow._id !== getCreditDocId(outlineId, savedRow.id)
  ) return;
  await flushCreditsHistoryFromRows(
    dispatch,
    getState,
    db,
    savedRow.hidden ? [] : [savedRow],
    canCommit,
  );
}
