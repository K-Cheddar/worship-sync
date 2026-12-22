/**
 * Pure display-matching helpers for WindowStateManager.
 * Kept free of Electron APIs so unit tests can cover reboot ID remapping.
 */

export type DisplayBoundsLike = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DisplayLike = {
  id: number;
  bounds: DisplayBoundsLike;
  workArea?: DisplayBoundsLike;
};

export const findDisplayById = <T extends DisplayLike>(
  displays: T[],
  displayId: number | undefined | null,
): T | undefined => {
  if (displayId === undefined || displayId === null) return undefined;
  return displays.find((d) => d.id === displayId);
};

export const findDisplayByBounds = <T extends DisplayLike>(
  displays: T[],
  bounds: DisplayBoundsLike | undefined,
): T | undefined => {
  if (!bounds) return undefined;
  const { x, y, width, height } = bounds;
  return displays.find((d) => {
    const b = d.bounds;
    return b.x === x && b.y === y && b.width === width && b.height === height;
  });
};

/**
 * Best guess of which screen a window belongs on when nothing is saved yet.
 *
 * The original surfaces keep their historical guesses. A window opened for a
 * display output has no history to go on, so it lands on the first secondary
 * screen rather than covering the operator's main screen.
 */
export const pickFallbackDisplay = <T extends DisplayLike>(
  displays: T[],
  windowType: string,
  primary: T,
): T => {
  const connectedPrimary = findDisplayById(displays, primary.id) ?? primary;
  const secondaryDisplays = displays.filter(
    (display) => display.id !== connectedPrimary.id,
  );
  if (secondaryDisplays.length === 0) return connectedPrimary;
  if (windowType === "monitor" || windowType === "board") {
    return secondaryDisplays[1] ?? secondaryDisplays[0];
  }
  return secondaryDisplays[0];
};

const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 80;

export const hasMeaningfulWorkAreaIntersection = (
  bounds: DisplayBoundsLike,
  workArea: DisplayBoundsLike,
): boolean => {
  const intersectionWidth = Math.max(
    0,
    Math.min(bounds.x + bounds.width, workArea.x + workArea.width) -
      Math.max(bounds.x, workArea.x),
  );
  const intersectionHeight = Math.max(
    0,
    Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y),
  );
  return (
    intersectionWidth >= Math.min(MIN_VISIBLE_WIDTH, bounds.width) &&
    intersectionHeight >= Math.min(MIN_VISIBLE_HEIGHT, bounds.height)
  );
};

/** Keep accessible saved controller bounds; otherwise place them on a connected work area. */
export const getAccessibleMainWindowBounds = <T extends DisplayLike>(
  savedBounds: DisplayBoundsLike | undefined,
  displays: T[],
  primaryDisplay: T,
): DisplayBoundsLike | undefined => {
  if (
    !savedBounds ||
    !Number.isFinite(savedBounds.x) ||
    !Number.isFinite(savedBounds.y) ||
    !Number.isFinite(savedBounds.width) ||
    !Number.isFinite(savedBounds.height) ||
    savedBounds.width <= 0 ||
    savedBounds.height <= 0
  ) {
    return undefined;
  }

  if (
    displays.some((display) =>
      hasMeaningfulWorkAreaIntersection(
        savedBounds,
        display.workArea ?? display.bounds,
      ),
    )
  ) {
    return savedBounds;
  }

  const destination =
    findDisplayById(displays, primaryDisplay.id) ?? displays[0] ?? primaryDisplay;
  const workArea = destination.workArea ?? destination.bounds;
  const width = Math.min(savedBounds.width, workArea.width);
  const height = Math.min(savedBounds.height, workArea.height);
  return {
    x: workArea.x,
    y: workArea.y,
    width,
    height,
  };
};
