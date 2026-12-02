import type { AppDispatch, RootState } from "../store/store";
import {
  mergeVisibleCreditsIntoHistory,
  initiateCreditsHistory,
} from "../store/creditsSlice";
import { appendCreditHistoryLines } from "./dbUtils";

type CreditsDb = Parameters<typeof appendCreditHistoryLines>[0];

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

  const prevHistory = credits.creditsHistory ?? {};
  const visible = credits.list.filter(c => !c.hidden && (!creditId || c.id === creditId));
  const merged = mergeVisibleCreditsIntoHistory(prevHistory, visible);
  const uniqueHeadings = [
    ...new Set(visible.map((c) => c.heading.trim()).filter(Boolean)),
  ];
  const headingsToSave = uniqueHeadings.filter(
    (h) => JSON.stringify(merged[h]) !== JSON.stringify(prevHistory[h]),
  );

  if (headingsToSave.length === 0) return;
  dispatch(initiateCreditsHistory(merged));
  if (!db) return;
  try {
    const additions = Object.fromEntries(headingsToSave.map(heading => [
      heading, merged[heading].filter(line => !(prevHistory[heading] ?? []).includes(line)),
    ]));
    await appendCreditHistoryLines(db, additions, headingsToSave, canCommit);
  } catch (e) {
    console.error("appendCreditHistoryLines failed", e);
  }
}
