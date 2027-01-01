import type { WindowPlacementResult } from "../types/electron";

export const getWindowPlacementFailureMessage = (
  result: WindowPlacementResult,
): string | null => {
  switch (result) {
    case "display-unavailable":
      return "That display is no longer available. Refresh the display list and try again.";
    case "window-load-failed":
      return "The display window could not load. Choose Recover from the display menu to try again.";
    case "placement-failed":
      return "The window could not be placed on that display. Refresh the display list and try again.";
    case "window-not-open":
      return "The display window is no longer open. Try opening it again.";
    case "shutting-down":
    case "superseded":
    case "placed":
      return null;
  }
};
