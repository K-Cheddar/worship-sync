import {
  COLLAPSED_FILTERED_ITEM_ROW_HEIGHT,
  estimateFilteredItemRowHeight,
  getLibraryItemVirtualKey,
  isFilteredItemLyricsExpanded,
} from "./filteredItemsVirtualRowHeight";
import type { filteredItemsListType } from "./FilteredItems";

const baseItem = (
  overrides: Partial<filteredItemsListType> = {},
): filteredItemsListType =>
  ({
    _id: "song-1",
    name: "Test Song",
    type: "song",
    ...overrides,
  }) as filteredItemsListType;

describe("estimateFilteredItemRowHeight", () => {
  it("uses collapsed height when lyrics are not expanded", () => {
    expect(
      estimateFilteredItemRowHeight(
        baseItem({ matchedWords: "The Lord is my shepherd" }),
        false,
        false,
      ),
    ).toBeGreaterThanOrEqual(COLLAPSED_FILTERED_ITEM_ROW_HEIGHT);
  });

  it("estimates taller rows for expanded lyric snippets", () => {
    const collapsed = estimateFilteredItemRowHeight(
      baseItem({ matchedWords: "short line" }),
      false,
      false,
    );
    const expanded = estimateFilteredItemRowHeight(
      baseItem({ matchedWords: "short line", showWords: true }),
      false,
      false,
    );

    expect(expanded).toBeGreaterThan(collapsed);
    expect(expanded).toBeLessThan(220);
  });

  it("adds height when artist metadata is shown", () => {
    const title = "697 - Shout With Joy To God, All The Earth!";
    const withoutArtist = estimateFilteredItemRowHeight(
      baseItem({ name: title }),
      false,
      false,
    );
    const withArtist = estimateFilteredItemRowHeight(
      baseItem({ name: title }),
      false,
      true,
    );

    expect(withArtist).toBeGreaterThan(withoutArtist);
  });

  it("accounts for long titles that wrap in collapsed rows", () => {
    const shortTitle = estimateFilteredItemRowHeight(
      baseItem({ name: "Short title" }),
      false,
      false,
    );
    const longTitle = estimateFilteredItemRowHeight(
      baseItem({
        name: "697 - Shout With Joy To God, All The Earth! A Very Long Hymn Title That Keeps Going",
      }),
      false,
      false,
    );

    expect(longTitle).toBeGreaterThan(shortTitle);
  });

  it("accounts for compact song artist and key/arrangement lines", () => {
    const item = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens" });
    const titleAndArtist = estimateFilteredItemRowHeight(item, false, true, true, false, true, 260);
    const titleArtistAndVersion = estimateFilteredItemRowHeight(item, false, true, true, false, true, 260, true);

    expect(titleArtistAndVersion).toBeGreaterThan(titleAndArtist);
  });

  it("estimates compact titles beyond four wrapped lines", () => {
    const fourLines = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens Again" });
    const manyLines = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens Again And Again And Again And Again" });

    expect(
      estimateFilteredItemRowHeight(manyLines, false, false, true, true, true, 240),
    ).toBeGreaterThan(
      estimateFilteredItemRowHeight(fourLines, false, false, true, true, true, 240),
    );
  });

  it("estimates the stacked action row for compact library columns", () => {
    const item = baseItem();
    const desktopLibraryRow = estimateFilteredItemRowHeight(item, false, false, false);
    const compactLibraryRow = estimateFilteredItemRowHeight(item, false, false, true, false, false, 320);
    const stackedSelectionRow = estimateFilteredItemRowHeight(item, false, false, true, true, true, 280);

    expect(compactLibraryRow).toBeGreaterThan(desktopLibraryRow);
    expect(stackedSelectionRow).toBeGreaterThan(compactLibraryRow);
  });
});

describe("getLibraryItemVirtualKey", () => {
  it("changes when lyrics expand or collapse", () => {
    const item = baseItem({ matchedWords: "praise the Lord" });
    const collapsed = getLibraryItemVirtualKey(item, false);
    const expanded = getLibraryItemVirtualKey(
      { ...item, showWords: true },
      false,
    );

    expect(collapsed).not.toBe(expanded);
    expect(isFilteredItemLyricsExpanded(item, false)).toBe(false);
    expect(isFilteredItemLyricsExpanded({ ...item, showWords: true }, false)).toBe(
      true,
    );
  });
});
