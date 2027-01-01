import {
  COLLAPSED_FILTERED_ITEM_ROW_HEIGHT,
  getCompactFilteredItemActionLayout,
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
      ),
    ).toBeGreaterThanOrEqual(COLLAPSED_FILTERED_ITEM_ROW_HEIGHT);
  });

  it("estimates taller rows for expanded lyric snippets", () => {
    const collapsed = estimateFilteredItemRowHeight(
      baseItem({ matchedWords: "short line" }),
      false,
    );
    const expanded = estimateFilteredItemRowHeight(
      baseItem({ matchedWords: "short line", showWords: true }),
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
    );
    const withArtist = estimateFilteredItemRowHeight(
      baseItem({ name: title }),
      false,
      { hasArtist: true },
    );

    expect(withArtist).toBeGreaterThan(withoutArtist);
  });

  it("accounts for long titles that wrap in collapsed rows", () => {
    const shortTitle = estimateFilteredItemRowHeight(
      baseItem({ name: "Short title" }),
      false,
    );
    const longTitle = estimateFilteredItemRowHeight(
      baseItem({
        name: "697 - Shout With Joy To God, All The Earth! A Very Long Hymn Title That Keeps Going",
      }),
      false,
    );

    expect(longTitle).toBeGreaterThan(shortTitle);
  });

  it("accounts for compact secondary metadata wrapping beneath the title", () => {
    const item = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens" });
    const titleAndArtist = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      libraryWidth: 360,
      compactActionWidths: [44],
      compactMetadata: "Updated Nov 2, 2026 · Fixture artist",
    });
    const titleArtistAndVersion = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      libraryWidth: 360,
      compactActionWidths: [44],
      compactMetadata: "Updated Nov 2, 2026 · Traditional · Key G · 2 arrangements",
    });

    expect(titleArtistAndVersion).toBeGreaterThan(titleAndArtist);
  });

  it("remeasures for a longer author metadata line", () => {
    const item = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens" });
    const shortMetadata = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      selectionMode: true,
      libraryWidth: 360,
      compactActionWidths: [44],
      compactMetadata: "Updated Nov 2, 2026 · Fixture artist",
    });
    const longMetadata = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      selectionMode: true,
      libraryWidth: 360,
      compactActionWidths: [44],
      compactMetadata: "Updated Nov 2, 2026 · The editor responsible for all music and arrangements",
    });

    expect(longMetadata).toBeGreaterThan(shortMetadata);
  });

  it("estimates compact titles from the available width with selection and actions", () => {
    const fourLines = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens Again" });
    const manyLines = baseItem({ name: "A Long Song Title That Wraps On Narrow Screens Again And Again And Again And Again" });

    expect(
      estimateFilteredItemRowHeight(manyLines, false, {
        compactLayout: true,
        selectionMode: true,
        libraryWidth: 240,
        compactActionWidths: [44, 44],
      }),
    ).toBeGreaterThan(
      estimateFilteredItemRowHeight(fourLines, false, {
        compactLayout: true,
        selectionMode: true,
        libraryWidth: 240,
        compactActionWidths: [44, 44],
      }),
    );
  });

  it("keeps selection and a single overflow action on one ordinary compact row", () => {
    const item = baseItem();
    const layout = getCompactFilteredItemActionLayout(320, true, [44]);
    const height = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      selectionMode: true,
      libraryWidth: 320,
      compactActionWidths: [44],
    });

    expect(layout.stackActions).toBe(false);
    expect(height).toBe(53);
  });

  it("stacks actual compact actions only when the remaining title width is too narrow", () => {
    const item = baseItem();
    const layout = getCompactFilteredItemActionLayout(260, true, [44, 44]);
    const stackedHeight = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      selectionMode: true,
      libraryWidth: 260,
      compactActionWidths: [44, 44],
    });

    expect(layout.stackActions).toBe(true);
    expect(layout.titleWidth).toBe(192);
    expect(stackedHeight).toBe(101);
  });

  it("does not display or reserve metadata for a single arrangement", () => {
    const item = baseItem({ name: "Short title" });
    const standardRow = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      libraryWidth: 360,
      compactActionWidths: [44],
      compactMetadata: "Updated Nov 2, 2026",
    });
    const oneArrangement = estimateFilteredItemRowHeight(item, false, {
      compactLayout: true,
      libraryWidth: 360,
      compactActionWidths: [44],
      compactMetadata: "Updated Nov 2, 2026",
    });

    expect(oneArrangement).toBe(standardRow);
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
