import type { filteredItemsListType } from "./FilteredItems";

export const COLLAPSED_FILTERED_ITEM_ROW_HEIGHT = 36;
export const FILTERED_ITEM_ROW_GAP = 8;
export const EXTERNAL_STATUS_ROW_HEIGHT = 72;
export const EXTERNAL_RESULT_ROW_HEIGHT = 148;
export const COMPACT_FILTERED_ITEM_ACTION_HEIGHT = 44;
export const COMPACT_FILTERED_ITEM_ACTION_WIDTH = 44;

// These estimates only need to be close: each row remeasures itself via the
// virtualizer's ResizeObserver once mounted. Keeping them near the real DOM
// height avoids a visible jump between the estimated and measured layout.
const TITLE_LINE_HEIGHT = 24; // text-base line box
const ARTIST_LINE_HEIGHT = 20; // text-sm line with no gap below the title
const ROW_VERTICAL_PADDING = 4; // py-0.5 (top + bottom)
const COMPACT_ROW_VERTICAL_PADDING = 8; // py-1 (top + bottom)
const ROW_BORDER = 1; // border-b
const DESKTOP_ROW_MIN_HEIGHT = 36;
const COMPACT_SELECTION_COLUMN_WIDTH = COMPACT_FILTERED_ITEM_ACTION_WIDTH;
const COMPACT_HORIZONTAL_PADDING = 20;
const COMPACT_COLUMN_GAP = 4;
const COMPACT_MIN_TITLE_WIDTH = 112;

export type CompactFilteredItemActionLayout = {
  stackActions: boolean;
  titleWidth: number;
};

/** Uses the same row gutters, touch columns, and action widths as the compact DOM. */
export const getCompactFilteredItemActionLayout = (
  libraryWidth: number,
  selectionMode: boolean,
  actionWidths: readonly number[],
): CompactFilteredItemActionLayout => {
  const estimatedWidth = libraryWidth || 320;
  const selectionWidth = selectionMode ? COMPACT_SELECTION_COLUMN_WIDTH : 0;
  const actionWidth = actionWidths.reduce((total, width) => total + width, 0) +
    Math.max(0, actionWidths.length - 1) * COMPACT_COLUMN_GAP;
  const columnGapCount = selectionMode ? 2 : 1;
  const inlineTitleWidth = Math.max(
    0,
    estimatedWidth - COMPACT_HORIZONTAL_PADDING - selectionWidth - actionWidth -
      columnGapCount * COMPACT_COLUMN_GAP,
  );
  const stackActions = libraryWidth > 0 && actionWidth > 0 &&
    inlineTitleWidth < COMPACT_MIN_TITLE_WIDTH;
  const stackedTitleWidth = Math.max(
    0,
    estimatedWidth - COMPACT_HORIZONTAL_PADDING - selectionWidth -
      (selectionMode ? COMPACT_COLUMN_GAP : 0),
  );

  return {
    stackActions,
    titleWidth: stackActions ? stackedTitleWidth : inlineTitleWidth,
  };
};

export type FilteredItemRowHeightOptions = {
  hasArtist?: boolean;
  compactMetadata?: string;
  compactLayout?: boolean;
  selectionMode?: boolean;
  libraryWidth?: number;
  compactActionWidths?: readonly number[];
};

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
  {
    hasArtist = false,
    compactMetadata = "",
    compactLayout = false,
    selectionMode = false,
    libraryWidth = 0,
    compactActionWidths = [],
  }: FilteredItemRowHeightOptions = {},
): number => {
  if (!item) return COLLAPSED_FILTERED_ITEM_ROW_HEIGHT;

  const estimatedWidth = libraryWidth || (compactLayout ? 320 : 1024);
  const compactActionLayout = compactLayout
    ? getCompactFilteredItemActionLayout(libraryWidth, selectionMode, compactActionWidths)
    : undefined;
  const horizontalPadding = compactLayout ? COMPACT_HORIZONTAL_PADDING : 48;
  const selectionWidth = selectionMode ? (compactLayout ? COMPACT_SELECTION_COLUMN_WIDTH : 24) : 0;
  const iconWidth = compactLayout ? 0 : 24;
  const gaps = compactLayout ? 0 : 32;
  const titleWidth = Math.max(
    64,
    compactActionLayout?.titleWidth ??
      estimatedWidth - horizontalPadding - selectionWidth - iconWidth - gaps,
  );
  const charsPerLine = compactLayout
    ? Math.max(8, Math.floor(titleWidth / 8))
    : 36;
  const estimatedTitleLines = Math.max(1, Math.ceil(item.name.length / charsPerLine));
  const titleLines = compactLayout
    ? estimatedTitleLines
    : Math.min(estimatedTitleLines, 4);
  const compactMetadataCharsPerLine = Math.max(8, Math.floor(titleWidth / 7));
  const compactMetadataLineCount = compactMetadata
    ? Math.max(1, Math.ceil(compactMetadata.length / compactMetadataCharsPerLine))
    : 0;
  const metadataLineCount = compactLayout
    ? compactMetadataLineCount
    : Number(hasArtist);
  const titleBlock = Math.max(
    compactLayout ? COMPACT_FILTERED_ITEM_ACTION_HEIGHT : 0,
    titleLines * TITLE_LINE_HEIGHT + metadataLineCount * ARTIST_LINE_HEIGHT,
  );
  const verticalPadding = compactLayout
    ? COMPACT_ROW_VERTICAL_PADDING
    : ROW_VERTICAL_PADDING;
  const stackedActionsHeight = compactActionLayout?.stackActions
    ? COMPACT_FILTERED_ITEM_ACTION_HEIGHT + COMPACT_COLUMN_GAP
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
