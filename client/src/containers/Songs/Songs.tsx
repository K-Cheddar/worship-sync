import type { NormalizedLrclibTrack } from "../../utils/lrclib";
import type { DBItem, LibraryUsageContext } from "../../types";
import ItemLibrary from "../ItemLibrary/ItemLibrary";

const Songs = ({
  usageContext = "controller-item-library",
  onCreateNew,
  onCreateFromExternal,
  onAddSongToServicePlan,
  songToOpen,
  onSongDetailsVisibilityChange,
}: {
  usageContext?: Exclude<LibraryUsageContext, "selection">;
  onCreateNew?: () => void;
  onCreateFromExternal?: (candidate: NormalizedLrclibTrack) => void;
  onAddSongToServicePlan?: (song: DBItem) => void;
  songToOpen?: { songId: string; requestId: number } | null;
  onSongDetailsVisibilityChange?: (isOpen: boolean) => void;
} = {}) => (
  <ItemLibrary
    usageContext={usageContext}
    routeFilter="song"
    onCreateNew={onCreateNew}
    onCreateFromExternal={onCreateFromExternal}
    onAddSongToServicePlan={onAddSongToServicePlan}
    songToOpen={songToOpen}
    onSongDetailsVisibilityChange={onSongDetailsVisibilityChange}
  />
);

export default Songs;
