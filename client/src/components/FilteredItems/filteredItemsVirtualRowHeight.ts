import type { filteredItemsListType } from "./FilteredItems";

export const COLLAPSED_FILTERED_ITEM_ROW_HEIGHT = 36;
export const FILTERED_ITEM_ROW_GAP = 8;
export const EXTERNAL_STATUS_ROW_HEIGHT = 72;
export const EXTERNAL_RESULT_ROW_HEIGHT = 148;

// These estimates only need to be close: each row remeasures itself via the
// virtualizer's ResizeObserver once mounted. Keeping them near the real DOM
// height avoids a visible jump between the estimated and measured layout.
const TITLE_LINE_HEIGHT = 24; // text-base line box
const ARTIST_LINE_HEIGHT = 20; // text-sm line with no gap below the title
const ROW_VERTICAL_PADDING = 4; // py-0.5 (top + bottom)
const COMPACT_ROW_VERTICAL_PADDING = 8; // py-1 (top + bottom)
const ROW_BORDER = 1; // border-b
const DESKTOP_ROW_MIN_HEIGHT = 36;
const COMPACT_ACTION_HEIGHT = 44;

export const isFilteredItemLyricsExpanded = (
  item: filteredItemsListType,
  globalShowWords: boolean,
): boolean => {
  const matchedWords = item.matchedWords?.trim();
  if (!matchedWords) return false;
  return item.showWords ?? globalShowWords;
};

export const getLibraryItemVirtualKey = (
  item: filteredItemsListType,
  globalShowWords: boolean,
): string => {
  const expanded = isFilteredItemLyricsExpanded(item, globalShowWords);
  return `${item._id}:${expanded ? "open" : "closed"}`;
};

/** Content-aware guess for virtual row height — remeasured after layout. */
export const estimateFilteredItemRowHeight = (
  item: filteredItemsListType | undefined,
  globalShowWords: boolean,
  hasArtist: boolean,
  compactLayout = false,
  selectionMode = false,
  stackCompactActions = false,
  libraryWidth = 0,
  hasSongVersionInfo = false,
): number => {
  if (!item) return COLLAPSED_FILTERED_ITEM_ROW_HEIGHT;

  const estimatedWidth = libraryWidth || (compactLayout ? 320 : 1024);
  const horizontalPadding = compactLayout ? 20 : 48;
  const selectionWidth = selectionMode ? (compactLayout ? 44 : 24) : 0;
  const iconWidth = compactLayout ? (stackCompactActions ? 0 : 24) : 24;
  const actionWidth = compactLayout && !stackCompactActions ? 92 : 0;
  const gaps = compactLayout
    ? stackCompactActions
      ? selectionMode ? 8 : 0
      : 32
    : 32;
  const titleWidth = Math.max(
    64,
    estimatedWidth - horizontalPadding - selectionWidth - iconWidth - actionWidth - gaps,
  );
  const charsPerLine = compactLayout
    ? Math.max(8, Math.floor(titleWidth / 8))
    : 36;
  const estimatedTitleLines = Math.max(1, Math.ceil(item.name.length / charsPerLine));
  const titleLines = compactLayout
    ? estimatedTitleLines
    : Math.min(estimatedTitleLines, 4);
  const metadataLineCount = Number(hasArtist) + Number(compactLayout && hasSongVersionInfo);
  const titleBlock = Math.max(
    compactLayout ? COMPACT_ACTION_HEIGHT : 0,
    titleLines * TITLE_LINE_HEIGHT + metadataLineCount * ARTIST_LINE_HEIGHT,
  );
  const verticalPadding = compactLayout
    ? COMPACT_ROW_VERTICAL_PADDING
    : ROW_VERTICAL_PADDING;
  const stackedActionsHeight = compactLayout && stackCompactActions
    ? COMPACT_ACTION_HEIGHT + 4
    : 0;
  const collapsedHeight = Math.max(
    titleBlock + stackedActionsHeight + verticalPadding + ROW_BORDER,
    compactLayout ? 0 : DESKTOP_ROW_MIN_HEIGHT,
  );

  if (!isFilteredItemLyricsExpanded(item, globalShowWords)) {
    return collapsedHeight;
  }

  const matchedWords = item.matchedWords?.trim() ?? "";
  const wordCount = matchedWords
    .replace(/\n/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  const approxLines = Math.min(Math.max(1, Math.ceil(wordCount / 10)), 5);
  const lyricPanelHeight = Math.min(approxLines * 22 + 16, 128);

  return collapsedHeight + lyricPanelHeight + 8;
};
