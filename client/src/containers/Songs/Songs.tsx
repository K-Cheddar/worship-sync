import type { NormalizedLrclibTrack } from "../../utils/lrclib";
import type { LibraryUsageContext } from "../../types";
import ItemLibrary from "../ItemLibrary/ItemLibrary";

const Songs = ({
  usageContext = "controller-item-library",
  onCreateNew,
  onCreateFromExternal,
}: {
  usageContext?: Exclude<LibraryUsageContext, "selection">;
  onCreateNew?: () => void;
  onCreateFromExternal?: (candidate: NormalizedLrclibTrack) => void;
} = {}) => (
  <ItemLibrary
    usageContext={usageContext}
    routeFilter="song"
    onCreateNew={onCreateNew}
    onCreateFromExternal={onCreateFromExternal}
  />
);

export default Songs;
