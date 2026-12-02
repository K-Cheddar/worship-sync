import { createSlice, current, PayloadAction } from "@reduxjs/toolkit";
import isEqual from "lodash/isEqual";
import { CreditsInfo } from "../types";
import generateRandomId from "../utils/generateRandomId";

const historySort = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "base" });

function sortHistoryLines(lines: string[]): string[] {
  return [...lines].sort(historySort);
}

/** Pure merge of visible credits' lines into a history map. Used by reducer and debounced save. */
export function mergeVisibleCreditsIntoHistory(
  creditsHistory: Record<string, string[]>,
  visibleCredits: CreditsInfo[],
): Record<string, string[]> {
  const next = { ...creditsHistory };
  for (const credit of visibleCredits) {
    const key = credit.heading.trim();
    if (!key) continue;
    const lines = credit.text
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const existing = next[key] ?? [];
    next[key] = sortHistoryLines([...new Set([...existing, ...lines])]);
  }
  return next;
}

/** Unique lines from all headings in `creditsHistory`, sorted and deduped by trimmed lowercase text. */
export function flattenCreditsHistoryLines(
  creditsHistory: Record<string, string[]>,
): string[] {
  const byKey = new Map<string, string>();
  for (const lines of Object.values(creditsHistory)) {
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      const key = t.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, t);
    }
  }
  return sortHistoryLines([...byKey.values()]);
}

/** Remove one line (trimmed) from every heading that contains it. */
export function applyRemoveLineFromCreditsHistoryMap(
  creditsHistory: Record<string, string[]>,
  line: string,
): Record<string, string[]> {
  const trimmed = line.trim();
  if (!trimmed) return creditsHistory;
  const next: Record<string, string[]> = {};
  let changed = false;
  for (const [h, lines] of Object.entries(creditsHistory)) {
    const filtered = lines.filter((l) => l.trim() !== trimmed);
    if (filtered.length === lines.length) {
      next[h] = lines;
    } else {
      changed = true;
      if (filtered.length > 0) next[h] = sortHistoryLines(filtered);
    }
  }
  return changed ? next : creditsHistory;
}

const dummyList = [
  {
    id: "1ii2lhhaa5vngn4rnt1",
    heading: "Executive Producers",
    text: "Church Name, Pastor Name, Program Coordinator Name",
  },
  {
    id: "1ii2lhv06d5ognttipk",
    heading: "Production Manager",
    text: "Mr. Producer",
  },
  {
    id: "1ii2lhvo5c3mojaufji",
    heading: "Sabbath School",
    text: "The Sabbath School Panel",
  },
  {
    id: "1ii2li219jp15caovrp",
    heading: "Welcome & Reminders",
    text: "Church Clerk",
  },
  {
    id: "1ii2li2s1i64l5olfgi8",
    heading: "Call to Praise",
    text: "Elder Praise",
  },
  {
    id: "1ii2li3qlnlndds9ajl",
    heading: "Invocation",
    text: "Elder Invocation",
  },
  {
    id: "1ii2li4uctgtogc3lcio",
    heading: "Reading of the Word",
    text: "The Reader",
  },
  {
    id: "1ii2lici6729nkna30p8",
    heading: "Intercessory Prayer",
    text: "Mrs. Prayer Ministry",
  },
  {
    id: "1ii2lidg08phl9fjceb",
    heading: "Offertory",
    text: "Treasurer",
  },
  {
    id: "1ii2n58rnrh9v66cum48",
    heading: "Special Song",
    text: "Special Singer",
  },
  {
    id: "1ii2n5a1gbqu22j0qnt8",
    heading: "Sermon ",
    text: "The Pastor",
  },
  {
    id: "1ii2n5atlus5qai05q5g",
    heading: "Technical Director",
    text: "Mr. Director",
  },
  {
    id: "1ii2qh5gqht3trsm7bcg",
    heading: "Production Coordinators",
    text: "The Coordinating Team",
  },
  {
    id: "1ii2qhp80jeuhl0m4mhg",
    heading: "Audio Engineers",
    text: "Front of House - Mr. Mixer\nOnline - Mrs. Studio",
  },
  {
    id: "1ii2qj7lbhi4ra1mdb88",
    heading: "Camera Operators",
    text: "The Camera Crew",
  },
  {
    id: "1ii2qk9514kti204lv9o",
    heading: "Graphics",
    text: "Graphics Team",
  },
  {
    id: "1ii2qktdrk4evhfs062o",
    heading: "Text Master",
    text: "The Master of Texts",
  },
  {
    id: "1ii2qlhskb1odmu6g47",
    heading: "Praise Team",
    text: "Lead - Mr. Singer\nSinger One \nSinger Two\n Singer Three",
  },
  {
    id: "1ii2qnbhgsf1oq3bqvn",
    heading: "Band",
    text: "Keys - Pianist\nGuitar - Guitarist\nBass - Mr. Bass\nDrums - The Drummer",
  },
  {
    id: "1ii2qq5m6cs30bcv8hfo",
    heading: "Church Name",
    text: "",
  },
  {
    id: "1ii2qqn9kgs70vr15n6",
    heading: "Church Mission",
    text: "",
  },
];

// const dummyList = [
//   {
//     id: "1ii2li15sk4lrvslqje8",
//     heading: "Supreme Provider",
//     text: "Jesus Christ",
//   },
//   {
//     id: "1ii2lhhaa5vngn4rnt1",
//     heading: "Executive Producers",
//     text: "Eliathah SDA\nGreg Baldeo\nOrville Mullings\nDonna Cheddar\nClifton Anderson",
//   },
//   {
//     id: "1ii2lhv06d5ognttipk",
//     heading: "Production Manager",
//     text: "Sharon Cox",
//   },
//   {
//     id: "1ii2lhvo5c3mojaufji",
//     heading: "Sabbath School",
//     text: "Candace Bailey\nOwn Mullings\nJenska Jeanty\nJenskya Jeanty",
//   },
//   {
//     id: "1ii2li219jp15caovrp",
//     heading: "Welcome & Reminders",
//     text: "Jennifer Peters",
//   },
//   {
//     id: "1ii2li2s1i64l5olfgi8",
//     heading: "Call to Praise",
//     text: "Bertie Hall",
//   },
//   {
//     id: "1ii2li3qlnlndds9ajl",
//     heading: "Invocation",
//     text: "Bertie Hall",
//   },
//   {
//     id: "1ii2li4uctgtogc3lcio",
//     heading: "Reading of the Word",
//     text: "Candace and Nicholas Bailey",
//   },
//   {
//     id: "1ii2lici6729nkna30p8",
//     heading: "Intercessory Prayer",
//     text: "Nelih Morgan",
//   },
//   {
//     id: "1ii2lidg08phl9fjceb",
//     heading: "Offertory",
//     text: "Gorphine Tomlinson",
//   },
//   {
//     id: "1ii2n58rnrh9v66cum48",
//     heading: "Special Song",
//     text: "Sherian & Co",
//   },
//   {
//     id: "1ii2n5a1gbqu22j0qnt8",
//     heading: "Sermon ",
//     text: "Dr. Greg Baldeo",
//   },
//   {
//     id: "1ii2n5atlus5qai05q5g",
//     heading: "Technical Director",
//     text: "Brandon Cheddar",
//   },
//   {
//     id: "1ii2qh5gqht3trsm7bcg",
//     heading: "Production Coordinators",
//     text: "Dawnette Baldeo, Ariel",
//   },
//   {
//     id: "1ii2qhp80jeuhl0m4mhg",
//     heading: "Audio Engineers",
//     text: "Front of House - Donte Anderson\nOnline - Venecia Cheddar",
//   },
//   {
//     id: "1ii2qj7lbhi4ra1mdb88",
//     heading: "Camera Operators",
//     text: "Kevin Cheddar\nDavid Edwards\nZachary Cheddar\nJayden\nChaise",
//   },
//   {
//     id: "1ii2qk9514kti204lv9o",
//     heading: "Graphics",
//     text: "Judith Gayle",
//   },
//   {
//     id: "1ii2qktdrk4evhfs062o",
//     heading: "Text Master",
//     text: "Enya Cheddar",
//   },
//   {
//     id: "1ii2qlhskb1odmu6g47",
//     heading: "Praise Team",
//     text: "Lead - Brianda Edwards\nStephen Mills\nGuerdy Guerrier\nKayori Williams",
//   },
//   {
//     id: "1ii2qnbhgsf1oq3bqvn",
//     heading: "Band",
//     text: "Keys - Wes Pierre\nGuitar - Moses Pierre\nBass - Jimmy Fevrier\nDrums - TJ Valentine",
//   },
//   {
//     id: "1ii2qq5m6cs30bcv8hfo",
//     heading: "Eliathah Seventh-day Adventist Church",
//     text: "",
//   },
//   {
//     id: "1ii2qqn9kgs70vr15n6",
//     heading: "United For Impactful Service and Mission",
//     text: "",
//   },
// ];

export type CreditSetting = "transitionScene" | "creditsScene" | "scheduleName";
export type UndoRedoRecoveryStatus = {
  state: "saving" | "failed" | "conflict" | "mixed";
  count: number;
  savingCount: number;
  failedCount: number;
  conflictCount: number;
};
type CreditsEdit =
  | { kind: "row"; before: CreditsInfo; after: CreditsInfo }
  | { kind: "order"; before: string[]; after: string[]; starter: boolean }
  | { kind: "setting"; field: CreditSetting; before: string; after: string };

type CreditsState = {
  lastEdit?: CreditsEdit;
  orderSaveFailed?: boolean;
  undoRedoSaveStatus?: UndoRedoRecoveryStatus;
  indexOwner?: { database: string; outlineId: string };
  /** The visible list came from the built-in starter rows rather than a saved index. */
  isStarterList: boolean;
  list: CreditsInfo[];
  /** Visible rows mirrored for RTDB live display (synced under `credits/publishedList` in Firebase). */
  liveCredits: CreditsInfo[];
  /** Per-heading history of unique lines merged from visible credits. */
  creditsHistory: Record<string, string[]>;
  initialList: string[];
  isLoading: boolean;
  transitionScene: string;
  creditsScene: string;
  scheduleName: string;
  selectedCreditId: string;
  isInitialized: boolean;
};

const initialState: CreditsState = {
  isStarterList: false,
  list: [],
  liveCredits: [],
  creditsHistory: {},
  initialList: [],
  isLoading: true,
  transitionScene: "",
  creditsScene: "",
  scheduleName: "",
  selectedCreditId: "",
  isInitialized: false,
};

function recordOrder(state: CreditsState, before: string[]) {
  const after = state.list.map(credit => credit.id);
  if (!isEqual(before, after)) state.lastEdit = { kind: "order", before, after, starter: state.isStarterList };
}

function writeSetting(state: CreditsState, field: CreditSetting, after: string) {
  if (state[field] === after) return;
  state.lastEdit = { kind: "setting", field, before: state[field], after };
  state[field] = after;
}

export const creditsSlice = createSlice({
  name: "credits",
  initialState,
  reducers: {
    addCredit: (state, action: PayloadAction<CreditsInfo>) => {
      const before = state.list.map(credit => credit.id);
      const newCredit = action.payload;
      const selectedIndex = state.list.findIndex(
        (credit) => credit.id === state.selectedCreditId,
      );
      if (selectedIndex === -1) {
        state.list.push(newCredit);
      } else {
        state.list.splice(selectedIndex + 1, 0, newCredit);
      }
      state.selectedCreditId = newCredit.id;
      recordOrder(state, before);
    },
    addSavedCredit: (state, action: PayloadAction<CreditsInfo>) => {
      if (!state.list.some(credit => credit.id === action.payload.id)) {
        const before = state.list.map(credit => credit.id);
        const selected = before.indexOf(state.selectedCreditId);
        state.list.splice(selected < 0 ? before.length : selected + 1, 0, action.payload);
        recordOrder(state, before);
      }
      state.selectedCreditId = action.payload.id;
    },
    addSavedCreditAtOrder: (state, action: PayloadAction<{
      credit: CreditsInfo;
      creditIds?: string[];
      select?: boolean;
    }>) => {
      const { credit, creditIds, select = false } = action.payload;
      if (!state.list.some(item => item.id === credit.id)) {
        const before = state.list.map(item => item.id);
        const ordered = creditIds ?? [...before, credit.id];
        const targetPosition = ordered.indexOf(credit.id);
        const nextId = ordered.slice(targetPosition + 1).find(id => before.includes(id));
        const previousId = ordered.slice(0, targetPosition).reverse().find(id => before.includes(id));
        const insertAt = nextId ? before.indexOf(nextId)
          : previousId ? before.indexOf(previousId) + 1 : before.length;
        state.list.splice(insertAt, 0, credit);
        recordOrder(state, before);
      }
      if (select) state.selectedCreditId = credit.id;
    },
    selectCredit: (state, action: PayloadAction<string>) => {
      state.selectedCreditId = action.payload;
    },
    initiateTransitionScene: (state, action: PayloadAction<string>) => {
      state.transitionScene = action.payload;
    },
    setTransitionScene: (state, action: PayloadAction<string>) => {
      writeSetting(state, "transitionScene", action.payload);
    },
    initiateCreditsScene: (state, action: PayloadAction<string>) => {
      state.creditsScene = action.payload;
    },
    setCreditsScene: (state, action: PayloadAction<string>) => {
      writeSetting(state, "creditsScene", action.payload);
    },
    updateCreditsList: (state, action: PayloadAction<CreditsInfo[]>) => {
      const before = state.list.map(credit => credit.id);
      state.list = action.payload;
      recordOrder(state, before);
    },
    /** Sets liveCredits from visible rows and merges lines into shared creditsHistory (debounced / autosave). */
    syncVisibleCreditsMirrorAndHistory: (state) => {
      const visible = state.list.filter((c) => !c.hidden);
      state.liveCredits = visible.map((credit) => ({ ...credit }));
      state.creditsHistory = mergeVisibleCreditsIntoHistory(
        state.creditsHistory ?? {},
        visible,
      );
    },
    initiateCreditsList: {
      prepare: (credits: CreditsInfo[], owner?: CreditsState["indexOwner"], showStarter = credits.length === 0) =>
        ({ payload: credits, meta: { owner, showStarter } }),
      reducer: (state, action: PayloadAction<CreditsInfo[], string, { owner?: CreditsState["indexOwner"]; showStarter: boolean }>) => {
        state.indexOwner = action.meta.owner;
        state.lastEdit = undefined;
        state.undoRedoSaveStatus = undefined;
        state.isStarterList = action.meta.showStarter;
        if (action.meta.showStarter) {
          state.list = dummyList;
        } else {
          state.list = action.payload.map((credit) => ({
            ...credit,
            id: credit.id || generateRandomId(),
          }));
        }
        state.initialList = state.list.map((credit) => credit.id);
        state.isInitialized = true;
      },
    },
    initiateLiveCredits: (
      state,
      action: PayloadAction<CreditsInfo[]>,
    ) => {
      if (action.payload.length === 0) {
        state.liveCredits = [];
        return;
      }
      state.liveCredits = action.payload.map((credit) => ({
        ...credit,
        id: credit.id ?? generateRandomId(),
      }));
    },
    updateCreditsListFromRemote: (
      state,
      action: PayloadAction<CreditsInfo[]>,
    ) => {
      state.isStarterList = false;
      if (action.payload.length === 0) {
        state.list = [];
        return;
      }
      state.list = action.payload.map((credit) => ({
        ...credit,
        id: credit.id || generateRandomId(),
      }));
    },
    updateLiveCreditsFromRemote: (
      state,
      action: PayloadAction<CreditsInfo[]>,
    ) => {
      if (action.payload.length === 0) {
        state.liveCredits = [];
        return;
      }
      state.liveCredits = action.payload.map((credit) => ({
        ...credit,
        id: credit.id || generateRandomId(),
      }));
    },
    deleteCredit: (state, action: PayloadAction<string>) => {
      const before = state.list.map(credit => credit.id);
      state.list = state.list.filter((credit) => credit.id !== action.payload);
      recordOrder(state, before);
    },
    removeSavedCredit: (state, action: PayloadAction<string>) => {
      const before = state.list.map(credit => credit.id);
      state.list = state.list.filter(credit => credit.id !== action.payload);
      recordOrder(state, before);
    },
    updateCredit: (
      state,
      action: PayloadAction<Partial<CreditsInfo> & Pick<CreditsInfo, "id">>,
    ) => {
      state.list = state.list.map((credit) => {
        if (credit.id === action.payload.id) {
          const next = { ...credit, ...action.payload };
          if (credit.generatedBaselineText !== undefined) {
            const hasTextUpdate = Object.prototype.hasOwnProperty.call(action.payload, "text");
            next.generatedBaselineText = credit.generatedBaselineText;
            next.generatedSource = credit.generatedSource;
            next.generatedTextOverridden = hasTextUpdate
              ? next.text !== credit.generatedBaselineText
              : credit.generatedTextOverridden;
          }
          if (isEqual(credit, next)) return credit;
          state.lastEdit = { kind: "row", before: current(credit), after: next };
          return next;
        }
        return credit;
      });
    },
    updateCreditFromGeneration: (
      state,
      action: PayloadAction<CreditsInfo & { generatedSource: string }>,
    ) => {
      state.list = state.list.map((credit) => credit.id === action.payload.id
        ? {
            ...action.payload,
            generatedBaselineText: action.payload.text,
            generatedSource: action.payload.generatedSource,
            generatedTextOverridden: false,
          }
        : credit);
    },
    updateInitialList: (state) => {
      state.initialList = state.list.map((credit) => credit.id);
    },
    setIsLoading: (state, action: PayloadAction<boolean>) => {
      state.isLoading = action.payload;
    },
    setScheduleName: (state, action: PayloadAction<string>) => {
      writeSetting(state, "scheduleName", action.payload);
    },
    initiateScheduleName: (state, action: PayloadAction<string>) => {
      state.scheduleName = action.payload;
    },
    setIsInitialized: (state, action: PayloadAction<boolean>) => {
      state.isInitialized = action.payload;
      if (!action.payload) state.undoRedoSaveStatus = undefined;
    },
    restoreCreditsAfterUndo: (_state, action: PayloadAction<CreditsState>) => action.payload,
    setOrderSaveFailed: (state, action: PayloadAction<boolean>) => { state.orderSaveFailed = action.payload; },
    retryCreditOrderSave: () => {},
    setUndoRedoSaveStatus: (state, action: PayloadAction<UndoRedoRecoveryStatus | undefined>) => {
      state.undoRedoSaveStatus = action.payload;
    },
    retryUndoRedoSave: () => {},
    initiateCreditsHistory: (
      state,
      action: PayloadAction<Record<string, string[]>>,
    ) => {
      const raw = action.payload ?? {};
      state.creditsHistory = Object.fromEntries(
        Object.entries(raw).map(([heading, lines]) => [
          heading,
          sortHistoryLines(lines),
        ]),
      );
    },
    deleteCreditsHistoryEntry: (state, action: PayloadAction<string>) => {
      delete state.creditsHistory[action.payload];
    },
    updateCreditsHistoryEntry: (
      state,
      action: PayloadAction<{ heading: string; lines: string[] }>,
    ) => {
      const { heading, lines } = action.payload;
      state.creditsHistory[heading] = sortHistoryLines(lines);
    },
    removeCreditsHistoryLineEverywhere: (
      state,
      action: PayloadAction<string>,
    ) => {
      state.creditsHistory = applyRemoveLineFromCreditsHistoryMap(
        state.creditsHistory,
        action.payload,
      );
    },
    forceUpdate: () => {},
    markStarterCreditsPersisted: (
      state,
      action: PayloadAction<{ database: string; outlineId: string }>,
    ) => {
      if (state.indexOwner?.database === action.payload.database &&
          state.indexOwner.outlineId === action.payload.outlineId) {
        state.isStarterList = false;
      }
    },
  },
});

export const {
  addCredit,
  addSavedCredit,
  addSavedCreditAtOrder,
  selectCredit,
  initiateTransitionScene,
  setTransitionScene,
  initiateCreditsScene,
  setCreditsScene,
  updateCreditsList: updateList,
  syncVisibleCreditsMirrorAndHistory,
  deleteCredit,
  removeSavedCredit,
  updateCredit,
  updateCreditFromGeneration,
  initiateCreditsList,
  initiateCreditsHistory,
  deleteCreditsHistoryEntry,
  updateCreditsHistoryEntry,
  removeCreditsHistoryLineEverywhere,
  initiateLiveCredits,
  updateCreditsListFromRemote,
  updateLiveCreditsFromRemote,
  updateInitialList,
  setIsLoading,
  setScheduleName,
  initiateScheduleName,
  setIsInitialized,
  forceUpdate,
  markStarterCreditsPersisted,
  retryCreditOrderSave,
  setUndoRedoSaveStatus,
  retryUndoRedoSave,
} = creditsSlice.actions;

export default creditsSlice.reducer;
