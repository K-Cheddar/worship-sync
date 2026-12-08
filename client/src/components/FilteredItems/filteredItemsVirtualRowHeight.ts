import type { filteredItemsListType } from "./FilteredItems";

export const COLLAPSED_FILTERED_ITEM_ROW_HEIGHT = 40;
export const FILTERED_ITEM_ROW_GAP = 8;
export const EXTERNAL_STATUS_ROW_HEIGHT = 72;
export const EXTERNAL_RESULT_ROW_HEIGHT = 148;

// These estimates only need to be close: each row remeasures itself via the
// virtualizer's ResizeObserver once mounted. Keeping them near the real DOM
// height avoids a visible jump between the estimated and measured layout.
const TITLE_LINE_HEIGHT = 24; // text-base line box
const ARTIST_LINE_HEIGHT = 20; // text-sm line with no gap below the title
const AUDIT_VALUE_LINE_HEIGHT = 16; // single-line update date or actor
const ROW_VERTICAL_PADDING = 8; // py-1 (top + bottom)
const COMPACT_ROW_VERTICAL_PADDING = 16; // py-2 (top + bottom)
const ROW_BORDER = 2; // 1px border top + bottom
const ACTION_ROW_HEIGHT = 44; // touch-sized primary and overflow actions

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
  hasAuditMetadata = false,
  compactLayout = false,
  selectionMode = false,
): number => {
  if (!item) return COLLAPSED_FILTERED_ITEM_ROW_HEIGHT;

  const charsPerLine = compactLayout ? (selectionMode ? 27 : 34) : 36;
  const titleLines = Math.min(Math.max(1, Math.ceil(item.name.length / charsPerLine)), 4);
  const titleBlock =
    titleLines * TITLE_LINE_HEIGHT +
    (hasArtist ? ARTIST_LINE_HEIGHT : 0) +
    (hasAuditMetadata && compactLayout ? AUDIT_VALUE_LINE_HEIGHT : 0);
  const verticalPadding = compactLayout
    ? COMPACT_ROW_VERTICAL_PADDING
    : ROW_VERTICAL_PADDING;
  let collapsedHeight = Math.max(
    titleBlock + verticalPadding + ROW_BORDER,
    Math.max(ACTION_ROW_HEIGHT + verticalPadding + ROW_BORDER, COLLAPSED_FILTERED_ITEM_ROW_HEIGHT),
  );
  if (hasAuditMetadata) {
    collapsedHeight = Math.max(
      titleBlock + verticalPadding + ROW_BORDER,
      ACTION_ROW_HEIGHT + verticalPadding + ROW_BORDER,
      COLLAPSED_FILTERED_ITEM_ROW_HEIGHT,
    );
  }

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
