import {
  findDisplayByBounds,
  findDisplayById,
  getAccessibleMainWindowBounds,
  hasMeaningfulWorkAreaIntersection,
  pickFallbackDisplay,
} from "./windowDisplayMatch";

const displays = [
  { id: 10, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: 20, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
  { id: 30, bounds: { x: 3840, y: 0, width: 1280, height: 720 } },
];

describe("windowDisplayMatch", () => {
  it("findDisplayById returns the matching display", () => {
    expect(findDisplayById(displays, 20)?.id).toBe(20);
    expect(findDisplayById(displays, 99)).toBeUndefined();
    expect(findDisplayById(displays, undefined)).toBeUndefined();
  });

  it("findDisplayByBounds remaps after display IDs change", () => {
    const remapped = [
      { id: 101, bounds: displays[0].bounds },
      { id: 202, bounds: displays[1].bounds },
    ];
    expect(
      findDisplayByBounds(remapped, {
        x: 1920,
        y: 0,
        width: 1920,
        height: 1080,
      })?.id,
    ).toBe(202);
  });

  it("pickFallbackDisplay prefers secondary screens by window type", () => {
    expect(pickFallbackDisplay(displays, "projector", displays[0]).id).toBe(20);
    expect(pickFallbackDisplay(displays, "monitor", displays[0]).id).toBe(30);
    expect(pickFallbackDisplay(displays, "board", displays[0]).id).toBe(30);
    expect(
      pickFallbackDisplay([displays[0]], "projector", displays[0]).id,
    ).toBe(10);
  });

  it.each([
    ["projector", 10],
    ["monitor", 30],
    ["board", 30],
    ["lobby", 10],
  ])("finds the primary by ID when it appears elsewhere for %s", (windowType, expected) => {
    const ordered = [displays[0], displays[2], displays[1]];
    expect(pickFallbackDisplay(ordered, windowType, displays[1]).id).toBe(expected);
  });

  it("keeps an accessible negative-coordinate layout", () => {
    const saved = { x: -1600, y: -120, width: 1280, height: 800 };
    expect(
      getAccessibleMainWindowBounds(
        saved,
        [
          {
            id: 10,
            bounds: { x: -1920, y: -200, width: 1920, height: 1200 },
            workArea: { x: -1920, y: -200, width: 1920, height: 1160 },
          },
        ],
        displays[0],
      ),
    ).toEqual(saved);
  });

  it("moves inaccessible saved bounds into the current primary work area and clamps size", () => {
    const currentPrimary = {
      id: 10,
      bounds: { x: -100, y: 0, width: 900, height: 700 },
      workArea: { x: -100, y: 30, width: 900, height: 650 },
    };
    expect(
      getAccessibleMainWindowBounds(
        { x: 5000, y: 4000, width: 1200, height: 800 },
        [currentPrimary],
        currentPrimary,
      ),
    ).toEqual({ x: -100, y: 30, width: 900, height: 650 });
  });

  it("requires usable work-area overlap rather than a center-point match", () => {
    const workArea = { x: 0, y: 0, width: 800, height: 600 };
    expect(
      hasMeaningfulWorkAreaIntersection(
        { x: 799, y: 20, width: 1000, height: 500 },
        workArea,
      ),
    ).toBe(false);
    expect(
      hasMeaningfulWorkAreaIntersection(
        { x: 700, y: 20, width: 1000, height: 500 },
        workArea,
      ),
    ).toBe(true);
  });
});
