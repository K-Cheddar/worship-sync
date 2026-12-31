import { createSlice, createAsyncThunk, PayloadAction } from "@reduxjs/toolkit";
import { bookType, chapterType, verseType } from "../types";
import { bibleStructure } from "../utils/bibleStructure";
import { DEFAULT_BIBLE_VERSION, resolveBibleVersion } from "../utils/bibleVersions";
import type { RootState } from "./store";

export type OpenBibleAtLocationPayload = {
  book: string;
  chapter: string;
  version: string;
  verseRange?: string;
};

type BibleState = {
  version: string;
  versionScopeKey: string;
  hasExplicitVersionSelection: boolean;
  books: bookType[];
  book: number;
  chapters: chapterType[];
  chapter: number;
  verses: verseType[];
  chapterRequestId: number;
  loadedChapterKey: string;
  startVerse: number;
  endVerse: number;
  isLoadingChapter: boolean;
  searchValues: {
    book: string;
    chapter: string;
    startVerse: string;
    endVerse: string;
  };
  search: string;
};

const initialState: BibleState = {
  version: DEFAULT_BIBLE_VERSION,
  versionScopeKey: "",
  hasExplicitVersionSelection: false,
  books: bibleStructure.books,
  book: 0,
  chapters: bibleStructure.books[0].chapters,
  chapter: 0,
  verses: bibleStructure.books[0].chapters[0].verses,
  chapterRequestId: 0,
  loadedChapterKey: "",
  startVerse: 0,
  endVerse: 0,
  isLoadingChapter: false,
  searchValues: { book: "", chapter: "", startVerse: "", endVerse: "" },
  search: "",
};

const normalizeBibleVersion = (value: string): string =>
  String(value || "")
    .trim()
    .toLowerCase();

export const getBibleChapterSelectionKey = (selection: {
  version: string;
  book: number;
  chapter: number;
}): string => `${selection.version}:${selection.book}:${selection.chapter}`;

const invalidateLoadedChapter = (state: BibleState) => {
  state.chapterRequestId += 1;
  state.loadedChapterKey = "";
  state.verses = [];
  state.isLoadingChapter = true;
};

const normalizeBibleBookName = (value: string): string =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

const BIBLE_BOOK_ALIASES: Record<string, string> = {
  psalm: "Psalms",
  psalms: "Psalms",
  "song of songs": "Song of Solomon",
  "song of solomon": "Song of Solomon",
};

const resolveBibleBookIndex = (books: bookType[], bookName: string): number => {
  const normalizedBookName = normalizeBibleBookName(bookName);
  const canonicalBookName =
    BIBLE_BOOK_ALIASES[normalizedBookName] || bookName.trim();

  const exactIndex = books.findIndex(
    (book) =>
      normalizeBibleBookName(book.name) ===
      normalizeBibleBookName(canonicalBookName),
  );
  if (exactIndex !== -1) return exactIndex;

  return books.findIndex(
    (book) => normalizeBibleBookName(book.name) === normalizedBookName,
  );
};

const parseVerseRange = (
  value?: string,
): { startVerse: number; endVerse: number } | null => {
  const trimmed = String(value || "").trim();
  if (!trimmed) return null;

  const match = trimmed.match(/^(\d+)(?:-(\d+))?$/);
  if (!match) return null;

  const startVerse = Number(match[1]);
  const endVerse = Number(match[2] || match[1]);
  if (!Number.isInteger(startVerse) || !Number.isInteger(endVerse)) return null;
  if (startVerse < 1 || endVerse < startVerse) return null;

  return { startVerse, endVerse };
};

export const bibleSlice = createSlice({
  name: "bible",
  initialState,
  reducers: {
    setVersion: (state, action: PayloadAction<string>) => {
      const nextVersion = resolveBibleVersion(action.payload);
      if (state.version !== nextVersion) invalidateLoadedChapter(state);
      state.version = nextVersion;
      state.hasExplicitVersionSelection = true;
    },
    beginVersionScope: (state, action: PayloadAction<string>) => {
      if (state.versionScopeKey === action.payload) return;
      invalidateLoadedChapter(state);
      state.versionScopeKey = action.payload;
      state.version = DEFAULT_BIBLE_VERSION;
      state.hasExplicitVersionSelection = false;
    },
    applyChurchDefaultVersion: (
      state,
      action: PayloadAction<{ scopeKey: string; version: string }>,
    ) => {
      if (
        state.versionScopeKey === action.payload.scopeKey &&
        !state.hasExplicitVersionSelection &&
        state.version !== resolveBibleVersion(action.payload.version)
      ) {
        invalidateLoadedChapter(state);
        state.version = resolveBibleVersion(action.payload.version);
      }
    },
    setBooks: (state, action: PayloadAction<bookType[]>) => {
      state.books = action.payload;
    },
    setBook: (state, action: PayloadAction<number>) => {
      if (state.book !== action.payload) invalidateLoadedChapter(state);
      state.book = action.payload;
    },
    setChapters: (state, action: PayloadAction<chapterType[]>) => {
      state.chapters = action.payload;
    },
    setChapter: (state, action: PayloadAction<number>) => {
      if (state.chapter !== action.payload) invalidateLoadedChapter(state);
      state.chapter = action.payload;
    },
    chapterLoaded: (
      state,
      action: PayloadAction<{
        requestId: number;
        key: string;
        verses: verseType[];
      }>,
    ) => {
      if (
        action.payload.requestId !== state.chapterRequestId ||
        action.payload.key !== getBibleChapterSelectionKey(state)
      ) return;
      state.verses = action.payload.verses;
      state.loadedChapterKey = action.payload.key;
      state.isLoadingChapter = false;
      if (!state.searchValues.endVerse) {
        state.endVerse = Math.max(0, action.payload.verses.length - 1);
      }
      if (!state.searchValues.startVerse) state.startVerse = 0;
    },
    setStartVerse: (state, action: PayloadAction<number>) => {
      state.startVerse = action.payload;
    },
    setEndVerse: (state, action: PayloadAction<number>) => {
      state.endVerse = action.payload;
    },
    setLoadingChapter: (state, action: PayloadAction<boolean>) => {
      state.isLoadingChapter = action.payload;
    },
    setSearch: (state, action: PayloadAction<string>) => {
      state.search = action.payload;
    },
    setSearchValue: (
      state,
      action: PayloadAction<{
        type: "book" | "chapter" | "startVerse" | "endVerse";
        value: string;
      }>,
    ) => {
      const { type } = action.payload;
      state.searchValues[type] = action.payload.value;

      if (type === "book") {
        state.searchValues.chapter = "";
        state.searchValues.startVerse = "";
        state.searchValues.endVerse = "";
      }

      if (type === "chapter") {
        state.searchValues.startVerse = "";
        state.searchValues.endVerse = "";
      }

      if (type === "startVerse") {
        state.searchValues.endVerse = "";

        if (action.payload.value > state.searchValues.endVerse) {
          state.searchValues.endVerse = "";
        }
      }
    },
  },
});

export const {
  setVersion,
  beginVersionScope,
  applyChurchDefaultVersion,
  setBooks,
  setBook,
  setChapters,
  setChapter,
  chapterLoaded,
  setStartVerse,
  setEndVerse,
  setLoadingChapter,
  setSearchValue,
  setSearch,
} = bibleSlice.actions;

export const selectBibleChapterReady = (state: {
  version: string;
  book: number;
  chapter: number;
  loadedChapterKey: string;
}): boolean => state.loadedChapterKey === getBibleChapterSelectionKey(state);

export const openBibleAtLocation = createAsyncThunk<
  void,
  OpenBibleAtLocationPayload,
  { state: RootState }
>("bible/openBibleAtLocation", (payload, { getState, dispatch }) => {
  const {
    book: bookName,
    chapter: chapterName,
    version: versionVal,
    verseRange,
  } = payload;
  const { books } = getState().bible;
  const bookIndex = resolveBibleBookIndex(books, bookName);
  if (bookIndex === -1) return;
  const bookChapters = books[bookIndex]?.chapters;
  const chapterIndex =
    bookChapters?.findIndex((c) => c.name === chapterName) ?? -1;
  if (chapterIndex === -1) return;
  const parsedVerseRange = parseVerseRange(
    typeof verseRange === "string" ? verseRange.trim() : verseRange,
  );

  dispatch(bibleSlice.actions.setLoadingChapter(true));
  dispatch(bibleSlice.actions.setSearch(""));
  dispatch(bibleSlice.actions.setSearchValue({ type: "book", value: "" }));
  dispatch(bibleSlice.actions.setSearchValue({ type: "chapter", value: "" }));
  dispatch(bibleSlice.actions.setBook(bookIndex));
  dispatch(bibleSlice.actions.setChapters(bookChapters || []));
  dispatch(bibleSlice.actions.setChapter(chapterIndex));
  dispatch(bibleSlice.actions.setVersion(normalizeBibleVersion(versionVal)));

  if (parsedVerseRange) {
    dispatch(
      bibleSlice.actions.setSearchValue({
        type: "startVerse",
        value: parsedVerseRange.startVerse.toString(),
      }),
    );
    dispatch(
      bibleSlice.actions.setSearchValue({
        type: "endVerse",
        value: parsedVerseRange.endVerse.toString(),
      }),
    );
    dispatch(bibleSlice.actions.setStartVerse(parsedVerseRange.startVerse - 1));
    dispatch(bibleSlice.actions.setEndVerse(parsedVerseRange.endVerse - 1));
    return;
  }

  dispatch(
    bibleSlice.actions.setSearchValue({ type: "startVerse", value: "" }),
  );
  dispatch(bibleSlice.actions.setSearchValue({ type: "endVerse", value: "" }));
  dispatch(bibleSlice.actions.setStartVerse(0));
  dispatch(bibleSlice.actions.setEndVerse(0));
});

export default bibleSlice.reducer;
