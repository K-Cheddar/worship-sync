import type { NormalizedLrclibTrack } from "../../utils/lrclib";
import ItemLibrary from "../ItemLibrary/ItemLibrary";

const Songs = ({
  onCreateNew,
  onCreateFromExternal,
}: {
  onCreateNew?: () => void;
  onCreateFromExternal?: (candidate: NormalizedLrclibTrack) => void;
} = {}) => (
  <ItemLibrary
    routeFilter="song"
    onCreateNew={onCreateNew}
    onCreateFromExternal={onCreateFromExternal}
  />
);

export default Songs;
