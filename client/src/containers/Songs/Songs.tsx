import type { NormalizedLrclibTrack } from "../../utils/lrclib";
import type { LibraryUsageContext } from "../../types";
import ItemLibrary from "../ItemLibrary/ItemLibrary";

const Songs = ({
  usageContext = "controller-item-library",
  onCreateNew,
  onCreateFromExternal,
  songToOpen,
  onSongDetailsVisibilityChange,
}: {
  usageContext?: Exclude<LibraryUsageContext, "selection">;
  onCreateNew?: () => void;
  onCreateFromExternal?: (candidate: NormalizedLrclibTrack) => void;
  songToOpen?: { songId: string; requestId: number } | null;
  onSongDetailsVisibilityChange?: (isOpen: boolean) => void;
} = {}) => (
  <ItemLibrary
    usageContext={usageContext}
    routeFilter="song"
    onCreateNew={onCreateNew}
    onCreateFromExternal={onCreateFromExternal}
    songToOpen={songToOpen}
    onSongDetailsVisibilityChange={onSongDetailsVisibilityChange}
  />
);

export default Songs;
