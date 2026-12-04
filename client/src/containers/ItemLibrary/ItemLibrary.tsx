import { useEffect, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useDispatch, useSelector } from "../../hooks";
import FilteredItems from "../../components/FilteredItems/FilteredItems";
import NextServiceTimerItem from "../../components/FilteredItems/NextServiceTimerItem";
import ErrorBoundary from "../../components/ErrorBoundary/ErrorBoundary";
import { addItemToItemList } from "../../store/itemListSlice";
import { setLibraryFilter, setLibrarySearchValue, type LibraryFilter } from "../../store/itemLibraryUiSlice";
import { selectUnifiedItemLibrary } from "../../store/itemLibrarySelectors";
import { RootState } from "../../store/store";
import { NEXT_SERVICE_UPCOMING_REFRESH_GRACE_MS, SERVICE_TIME_COUNTDOWN_ID } from "../../constants/nextServiceTimer";
import useDisplayedUpcomingService from "../../hooks/useDisplayedUpcomingService";
import type { DBItem, LibraryUsageContext } from "../../types";
import type { NormalizedLrclibTrack } from "../../utils/lrclib";

const routeFilterBySegment: Record<string, LibraryFilter> = {
  songs: "song",
  free: "free",
  timers: "timer",
};
const filterHeading: Record<LibraryFilter, string> = {
  all: "All Items",
  song: "Songs",
  free: "Custom",
  timer: "Timers",
};
const filterLabel: Record<LibraryFilter, string> = {
  all: "item",
  song: "song",
  free: "custom item",
  timer: "timer",
};

type ItemLibraryProps = {
  usageContext?: Exclude<LibraryUsageContext, "selection">;
  /** Keeps directly rendered legacy containers aligned with their route. */
  routeFilter?: LibraryFilter;
  onCreateNew?: () => void;
  onCreateFromExternal?: (candidate: NormalizedLrclibTrack) => void;
};

const ItemLibrary = ({
  usageContext = "controller-item-library",
  routeFilter,
  onCreateNew,
  onCreateFromExternal,
}: ItemLibraryProps) => {
  const dispatch = useDispatch();
  const location = useLocation();
  const library = useSelector(selectUnifiedItemLibrary);
  const isItemCacheLoading = useSelector((state) => !state.allDocs.isInitialized);
  const {
    libraryFilter,
    librarySearchValue,
  } = useSelector((state: RootState) => state.itemLibraryUi);
  const { allSongDocs, allFreeFormDocs, allTimerDocs } = useSelector(
    (state: RootState) => state.allDocs,
  );
  const allDocs = useMemo<DBItem[]>(
    () => [...allSongDocs, ...allFreeFormDocs, ...allTimerDocs],
    [allSongDocs, allFreeFormDocs, allTimerDocs],
  );

  const pathSegments = location.pathname.split("/");
  const routeFilterFromLocation =
    routeFilterBySegment[pathSegments[pathSegments.length - 1] ?? ""];
  const routeFilterForPage = routeFilterFromLocation ?? routeFilter;
  const isStandaloneSongLibrary = usageContext === "standalone-song-library";
  const effectiveLibraryFilter = isStandaloneSongLibrary ? "song" : libraryFilter;

  useEffect(() => {
    if (!isStandaloneSongLibrary && routeFilterForPage) {
      dispatch(setLibraryFilter(routeFilterForPage));
    }
  }, [dispatch, isStandaloneSongLibrary, location.pathname, routeFilterForPage]);

  const services = useSelector(
    (state: RootState) => state.undoable.present.serviceTimes.list,
  );
  const upcomingService = useDisplayedUpcomingService(
    services,
    NEXT_SERVICE_UPCOMING_REFRESH_GRACE_MS,
    { keepRecentlyElapsedDuringGrace: true },
  );

  const pinnedTopContent = useMemo(() => {
    if (!upcomingService) return undefined;
    const serviceName = upcomingService.service.name || "Upcoming Service";
    return (
      <NextServiceTimerItem
        upcomingService={upcomingService}
        onAdd={() =>
          dispatch(
            addItemToItemList({
              name: serviceName,
              type: "service-time",
              _id: SERVICE_TIME_COUNTDOWN_ID,
              listId: "",
            }),
          )
        }
      />
    );
  }, [upcomingService, dispatch]);

  return (
    <ErrorBoundary>
      <FilteredItems
        list={library}
        type="all"
        heading={filterHeading[effectiveLibraryFilter]}
        label={filterLabel[effectiveLibraryFilter]}
        isLoading={isItemCacheLoading && library.length === 0}
        allDocs={allDocs}
        searchValue={librarySearchValue}
        setSearchValue={(value) => dispatch(setLibrarySearchValue(value))}
        libraryFilter={effectiveLibraryFilter}
        onLibraryFilterChange={isStandaloneSongLibrary
          ? undefined
          : (filter) => dispatch(setLibraryFilter(filter))}
        usageContext={usageContext}
        hideHeading={isStandaloneSongLibrary}
        onCreateNew={onCreateNew}
        onCreateFromExternal={onCreateFromExternal}
        pinnedTopContent={effectiveLibraryFilter === "timer" ? pinnedTopContent : undefined}
      />
    </ErrorBoundary>
  );
};

export default ItemLibrary;
