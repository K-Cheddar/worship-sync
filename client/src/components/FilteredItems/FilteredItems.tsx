import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "react-redux";
import { useDispatch, useSelector } from "../../hooks";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUpDown, FilePlus, Search, Tag, WholeWord } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import Button from "../Button/Button";
import SortableColumnButton from "../SortableColumnButton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/DropdownMenu";
import Spinner from "../Spinner/Spinner";
import Checkbox from "../Checkbox/Checkbox";
import SongSearchInput from "../SongList/SongSearchInput";
import DeleteModal from "../Modal/DeleteModal";
import {
  addItemToItemList,
  removeItemFromListById,
} from "../../store/itemListSlice";
import type { DBItem, LibraryUsageContext, ServiceItem } from "../../types";
import type { RootState } from "../../store/store";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useOptionalTransferActions, type DeletionSessionIdentity } from "../../context/transferContext";
import { useControllerBasePath } from "../../context/activeController";
import { ActionCreators } from "redux-undo";
import FilteredItem from "./FilteredItem";
import ViewSongSectionsDrawer from "../SongSections/ViewSongSectionsDrawer";
import ServicePlanCustomDocumentPreviewDialog from "../ServicePlanCustomDocumentPreviewDialog";
import { filterAndSortItemsForSearch, prepareItemSearchDocuments } from "../../utils/songSearchUtils";
import {
  createSongMetadataFromLrclib,
  getImportableLyricsFromTrack,
  type NormalizedLrclibTrack,
} from "../../utils/lrclib";
import { initialCreateItemState, setCreateItem } from "../../store/createItemSlice";
import { deleteTimer } from "../../store/timersSlice";
import { alternatingAdminListRowBg } from "../../utils/listRowStripes";
import { cn } from "../../utils/cnHelper";
import { searchLrclibTracks } from "../../api/lrclib";
import { deleteSongAudioWithRetry } from "../../api/auth";
import ExternalLyricsResultItem from "./ExternalLyricsResultItem";
import ViewExternalLyricsDrawer from "./ViewExternalLyricsDrawer";
import {
  EXTERNAL_SECTION_FOOTER_HEIGHT,
  EXTERNAL_SECTION_HEADER_HEIGHT,
  getExternalSectionClassName,
  getExternalSectionPosition,
} from "./externalResultsSection";
import {
  COLLAPSED_FILTERED_ITEM_ROW_HEIGHT,
  COMPACT_FILTERED_ITEM_ACTION_WIDTH,
  estimateFilteredItemRowHeight,
  EXTERNAL_RESULT_ROW_HEIGHT,
  EXTERNAL_STATUS_ROW_HEIGHT,
  getCompactFilteredItemActionLayout,
  getLibraryItemVirtualKey,
} from "./filteredItemsVirtualRowHeight";
import { canEditSongContent, isViewOnlyAccess } from "../../utils/accessTiers";
import { getContentDatabaseSessionToken } from "../../utils/contentReplicationActivity";
import { removeFirebaseTimerWithTransaction } from "../../utils/firebaseTimerDeletion";
import { usePresentationControllerMode } from "../../context/presentationControllerMode";
import { getPlatformCapabilities } from "../../utils/platformCapabilities";
import {
  resolveCreateItemDraftOwner,
  getCreateItemDraftStorageKey,
  hasMeaningfulCreateItemDraft,
} from "../../utils/createItemDraftPersistence";
import type { LibraryFilter } from "../../store/itemLibraryUiSlice";
import {
  FILTERED_COMPACT_LIBRARY_HEADER_GRID_COLUMNS,
  FILTERED_COMPACT_LIBRARY_ROW_PADDING,
  FILTERED_COMPACT_LIBRARY_SELECTION_HEADER_GRID_COLUMNS,
  FILTERED_LIBRARY_GRID_COLUMNS,
  FILTERED_LIBRARY_SELECTION_GRID_COLUMNS,
} from "./FilteredItem";
import {
  createItemLibraryDeletionProgress,
  deleteLibraryItemWithProgress,
} from "../../utils/itemLibraryDeletion";
import type { Transfer } from "../../context/transferModel";
import {
  getCompactItemLibraryMetadata,
  getItemLibrarySourceIndices,
  getItemLibraryAuditDisplay,
  sortItemLibraryResults,
  type ItemLibrarySortDirection,
  type ItemLibrarySortField,
} from "../../utils/itemLibraryPresentation";

type FilteredItemsProps = {
  list: ServiceItem[];
  type: string;
  heading: string;
  label: string;
  isLoading: boolean;
  libraryError?: string | null;
  isBackgroundSyncing?: boolean;
  onRetryLibrarySync?: () => void;
  allDocs: DBItem[];
  searchValue: string;
  setSearchValue: (value: string) => void;
  usageContext?: LibraryUsageContext;
  /** Opt-in unified library filters; omitted by embedded/category-specific callers. */
  libraryFilter?: LibraryFilter;
  onLibraryFilterChange?: (filter: LibraryFilter) => void;
  /** Rendered above the scrollable list — use for pinned virtual items (e.g. Upcoming Service). */
  pinnedTopContent?: React.ReactNode;
  /**
   * When set, primary row action calls this instead of adding to the live outline
   * (plan-picker attach mode).
   */
  onAddItem?: (item: ServiceItem) => void;
  /** Primary action label before the brief "Added." confirmation. */
  addButtonLabel?: string;
  /** Preserve a caller-specific create label in embedded selection contexts. */
  createButtonLabel?: string;
  /** When false, hide delete controls. Defaults to library mutate access. */
  showDelete?: boolean;
  /** When false, hide create + external lyrics chrome. Defaults to library mutate access. */
  showCreateAndExternal?: boolean;
  /**
   * When set, "Create a new …" is a button that calls this instead of linking to
   * `/controller/create` (e.g. plan picker modal that embeds create in-place).
   */
  onCreateNew?: () => void;
  /**
   * When set, external-lyrics "Create song" uses this instead of navigating to
   * `/controller/create` with a prefilled draft.
   */
  onCreateFromExternal?: (candidate: NormalizedLrclibTrack) => void;
  /** Standalone-library action; service-plan edit permission is owned by the page. */
  onAddSongToServicePlan?: (song: DBItem) => void;
  /** Open a saved song after creation or duplicate review without remounting the list. */
  songToOpen?: { songId: string; requestId: number } | null;
  /** Reports the actual song details drawer state to the standalone page shell. */
  onSongDetailsVisibilityChange?: (isOpen: boolean) => void;
  /** Owner scope for a song draft seeded from an online result. */
  draftContext?: string;
  /** Passed through to SongSearchInput (dark modal surfaces need explicit colors). */
  searchLabelClassName?: string;
  searchInputClassName?: string;
  /** When true, omit the page heading (modal / embedded use). */
  hideHeading?: boolean;
  /** Merged onto the root layout wrapper. */
  className?: string;
};

export type filteredItemsListType = ServiceItem & {
  matchPercentage?: number;
  /** Weighted title coverage; overall relevance also considers content. */
  titleMatch?: number;
  matchRank?: number;
  matchedWords?: string;
  showWords?: boolean;
};

type FilteredItemsVirtualRow =
  | { kind: "external-section-header" }
  | { kind: "external-section-footer" }
  | { kind: "external-loading" }
  | { kind: "external-error"; message: string }
  | { kind: "external-empty" }
  | { kind: "external"; candidate: NormalizedLrclibTrack }
  | { kind: "library-empty"; state: "no-results" | "empty" | "unavailable" }
  | { kind: "library"; item: filteredItemsListType; libraryIndex: number };

type DeleteConfirmation = { kind: "single" | "bulk"; items: ServiceItem[]; owner: DeletionOwner | null };
type DeletionOwner = DeletionSessionIdentity & {
  outlineOwnerKey?: string;
  outlineId?: string;
  outlineSession: number;
};

const SORT_DIRECTION_DEFAULT: Record<ItemLibrarySortField, ItemLibrarySortDirection> = {
  relevance: "descending",
  name: "ascending",
  updatedAt: "descending",
  createdAt: "descending",
  updatedBy: "ascending",
};

const getExternalCandidateKey = (candidate: NormalizedLrclibTrack) =>
  `${candidate.source}:${candidate.geniusId ?? candidate.lrclibId ?? candidate.trackName}:${candidate.artistName}`;

const getCreateLabel = (type: string, filter: LibraryFilter, label: string) => {
  if (type !== "all") return label;
  if (filter === "all") return "item";
  if (filter === "song") return "song";
  if (filter === "free") return "custom item";
  return "timer";
};

const FilteredItems = ({
  list,
  type,
  heading,
  label,
  isLoading,
  libraryError = null,
  isBackgroundSyncing = false,
  onRetryLibrarySync,
  allDocs,
  searchValue,
  setSearchValue,
  usageContext = "controller-item-library",
  libraryFilter = "all",
  onLibraryFilterChange,
  pinnedTopContent,
  onAddItem,
  addButtonLabel = "Add to outline",
  createButtonLabel,
  showDelete,
  showCreateAndExternal,
  onCreateNew,
  onCreateFromExternal,
  onAddSongToServicePlan,
  songToOpen,
  onSongDetailsVisibilityChange,
  draftContext,
  searchLabelClassName,
  searchInputClassName,
  hideHeading = false,
  className,
}: FilteredItemsProps) => {
  const location = useLocation();
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const transferActions = useOptionalTransferActions();
  const navigate = useNavigate();
  const controllerBasePath = useControllerBasePath();
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [libraryScrollbarGutterWidth, setLibraryScrollbarGutterWidth] = useState(0);
  const [libraryWidth, setLibraryWidth] = useState(0);
  const [draftSeedError, setDraftSeedError] = useState("");
  const { db, isMobile = false } = useContext(ControllerInfoContext) || {};
  const {
    access,
    churchId,
    userId,
    hostId,
    sessionKind,
    loginState,
    database: accountDatabase,
  } = useContext(GlobalInfoContext) || {};
  const librarySession = useSelector((state) => state.allDocs.session);
  const isStandaloneSongLibrary = usageContext === "standalone-song-library";
  const resolvedDraftContext = draftContext ?? (isStandaloneSongLibrary
    ? "song-library"
    : `controller:${controllerBasePath}`);
  const seededDraftOwnerKey = getCreateItemDraftStorageKey(resolveCreateItemDraftOwner({
    churchId,
    userId,
    hostId,
    sessionKind,
    loginState,
    databaseKey: accountDatabase,
    physicalDatabaseKey: db?.name,
    context: resolvedDraftContext,
  }));

  useEffect(() => {
    const scrollElement = listScrollRef.current;
    if (!scrollElement) return;

    const updateScrollbarGutter = () => {
      const width = Math.max(0, scrollElement.offsetWidth - scrollElement.clientWidth);
      setLibraryScrollbarGutterWidth((current) => current === width ? current : width);
      setLibraryWidth((current) => current === scrollElement.clientWidth
        ? current
        : scrollElement.clientWidth);
    };
    updateScrollbarGutter();

    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(updateScrollbarGutter);
    resizeObserver?.observe(scrollElement);
    window.addEventListener("resize", updateScrollbarGutter);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateScrollbarGutter);
    };
  }, []);

  const effectiveFilter: LibraryFilter = isStandaloneSongLibrary
    ? "song"
    : type === "all"
      ? libraryFilter
      : type === "song"
        ? "song"
        : type === "free"
          ? "free"
          : "timer";
  const showLibraryControls = type === "all";
  const compactLayout = (
    libraryWidth > 0
      ? libraryWidth < 900
      : true
  );
  const { mode } = usePresentationControllerMode();
  const isSelectionContext = usageContext === "selection";
  const canMutateLibrary = isStandaloneSongLibrary
    ? canEditSongContent(access)
    : !isViewOnlyAccess(access);
  const allowDelete = !isSelectionContext && showDelete !== false && (
    isStandaloneSongLibrary
      ? canEditSongContent(access)
      : canMutateLibrary && mode === "edit"
  );
  const canStartSelection = showLibraryControls && allowDelete && !isLoading;
  const showSelectionControls = canStartSelection;
  const showExternalSearch = type === "song" || (type === "all" && effectiveFilter === "song");
  const useDetailsGrid =
    type === "song" ||
    type === "free" ||
    (type === "all" && effectiveFilter !== "timer");
  const listForFilter = useMemo(() => {
    const supportedTypes = new Set(["song", "free", "timer"]);
    return list.filter(
      (item) =>
        supportedTypes.has(item.type) &&
        (effectiveFilter === "all" || item.type === effectiveFilter),
    );
  }, [list, effectiveFilter]);

  const docsById = useMemo(() => {
    prepareItemSearchDocuments(allDocs);
    const byId = new Map<string, DBItem>();
    for (const doc of allDocs) {
      byId.set(doc._id, doc);
    }
    return byId;
  }, [allDocs]);

  const songArtistById = useMemo(() => {
    const byId = new Map<string, string>();
    if (type !== "song" && effectiveFilter !== "song" && effectiveFilter !== "all") {
      return byId;
    }
    for (const doc of allDocs) {
      const artist = doc.songMetadata?.artistName?.trim();
      if (artist) {
        byId.set(doc._id, artist);
      }
    }
    return byId;
  }, [allDocs, effectiveFilter, type]);

  const [sortOverride, setSortOverride] = useState<ItemLibrarySortField | null>(null);
  const [sortDirectionOverride, setSortDirectionOverride] = useState<{
    field: ItemLibrarySortField;
    direction: ItemLibrarySortDirection;
  } | null>(null);
  const sortField = sortOverride ?? (searchValue.trim() ? "relevance" : "name");
  const sortDirection = sortDirectionOverride?.field === sortField
    ? sortDirectionOverride.direction
    : SORT_DIRECTION_DEFAULT[sortField];
  const changeLibrarySort = (field: ItemLibrarySortField) => {
    if (sortOverride !== field) {
      setSortOverride(field);
      setSortDirectionOverride({ field, direction: "ascending" });
      return;
    }
    if (sortDirection === "ascending") {
      setSortDirectionOverride({ field, direction: "descending" });
      return;
    }
    setSortOverride(null);
    setSortDirectionOverride(null);
  };
  const setLibrarySort = (
    field: ItemLibrarySortField | null,
    direction?: ItemLibrarySortDirection,
  ) => {
    if (!field) {
      setSortOverride(null);
      setSortDirectionOverride(null);
      return;
    }
    setSortOverride(field);
    setSortDirectionOverride({
      field,
      direction: direction ?? SORT_DIRECTION_DEFAULT[field],
    });
  };

  const [{
    list: filteredList,
    query: filteredSearchValue,
    sourceList: filteredSourceList,
    sourceDocs: filteredSourceDocs,
    sourceFilter: filteredSourceFilter,
  }, setSearchResults] = useState({
    list: listForFilter as filteredItemsListType[],
    query: "",
    sourceList: list,
    sourceDocs: allDocs,
    sourceFilter: effectiveFilter,
  });
  const setFilteredList = (list: filteredItemsListType[]) =>
    setSearchResults((previous) => ({ ...previous, list }));
  const orderedFilteredList = useMemo(() => {
    if (!showLibraryControls || sortOverride === null) return filteredList;
    return sortItemLibraryResults(filteredList, docsById, sortOverride, sortDirection);
  }, [docsById, filteredList, showLibraryControls, sortDirection, sortOverride]);
  const librarySourceIndices = useMemo(
    () => getItemLibrarySourceIndices(filteredList),
    [filteredList],
  );
  const [debouncedSearchValue, setDebouncedSearchValue] = useState("");
  const searchDebounceTimerRef = useRef<number | null>(null);
  const searchIntentRef = useRef({ query: debouncedSearchValue, filter: effectiveFilter });
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null);
  const [selectionState, setSelectionState] = useState({
    scopeKey: "",
    ids: new Set<string>(),
  });
  const selectionScopeKey = JSON.stringify([
    searchValue,
    effectiveFilter,
    usageContext,
    access,
    allowDelete,
    mode,
    churchId,
    userId,
    sessionKind,
    db?.name,
    librarySession,
  ]);
  const selectedItemIds = selectionState.scopeKey === selectionScopeKey
    ? selectionState.ids
    : new Set<string>();
  const [deletionNotice, setDeletionNotice] = useState("");

  const [showWords, setShowWords] = useState(false);
  const [isSearchLoading, setIsSearchLoading] = useState(false);
  const [isExternalSearchLoading, setIsExternalSearchLoading] = useState(false);
  const [externalSearchQuery, setExternalSearchQuery] = useState("");
  const [externalSearchResults, setExternalSearchResults] = useState<
    NormalizedLrclibTrack[]
  >([]);
  const [externalSearchError, setExternalSearchError] = useState("");
  const [externalSearchResultsOwnerKey, setExternalSearchResultsOwnerKey] = useState("");
  const [viewSectionsSongId, setViewSectionsSongId] = useState<string | null>(
    null,
  );
  const [viewSongInitialMode, setViewSongInitialMode] = useState<"view" | "edit">("view");
  const [viewExternalLyricsCandidate, setViewExternalLyricsCandidate] =
    useState<NormalizedLrclibTrack | null>(null);
  const externalSearchCacheRef = useRef(new Map<string, NormalizedLrclibTrack[]>());
  const externalSearchRequestIdRef = useRef(0);
  const externalSearchOwnerKey = JSON.stringify([
    searchValue.trim(), effectiveFilter, churchId, userId, hostId, sessionKind,
    db?.name, librarySession,
  ]);
  const externalSearchOwnerKeyRef = useRef(externalSearchOwnerKey);
  externalSearchOwnerKeyRef.current = externalSearchOwnerKey;
  const normalizedExternalSearchValue = searchValue.trim();
  const searchIdentity = searchValue.trim() ? searchValue : "";
  const searchResultsAreCurrent = !isSearchLoading &&
    filteredSearchValue === searchIdentity &&
    filteredSourceList === list &&
    filteredSourceDocs === allDocs &&
    filteredSourceFilter === effectiveFilter;

  /** Attach mode keeps its primary action available to read-only library users. */
  const allowAdd = isSelectionContext
    ? Boolean(onAddItem)
    : usageContext === "controller-item-library" &&
      canMutateLibrary &&
      getPlatformCapabilities().outputControl;
  const compactAddAction = usageContext === "controller-item-library";
  const getCompactActionWidths = (canAdd: boolean, hasOverflowActions: boolean) => {
    if (!compactLayout || !showLibraryControls) return [];
    const actionWidths: number[] = [];
    if (canAdd) {
      actionWidths.push(compactAddAction
        ? COMPACT_FILTERED_ITEM_ACTION_WIDTH
        : Math.max(88, addButtonLabel.length * 7 + 48));
    }
    if (hasOverflowActions) actionWidths.push(COMPACT_FILTERED_ITEM_ACTION_WIDTH);
    return actionWidths;
  };
  const getCompactActionWidthsForItem = (item: filteredItemsListType) => {
    const songDocument = docsById.get(item._id);
    const canEdit = searchResultsAreCurrent && !isSelectionContext &&
      item.type === "song" && canMutateLibrary;
    const canAttachToPlan = isStandaloneSongLibrary &&
      Boolean(onAddSongToServicePlan) && searchResultsAreCurrent &&
      item.type === "song" && songDocument?.type === "song";
    const canDeleteItem = allowDelete && searchResultsAreCurrent;
    const canViewSongDetails = searchResultsAreCurrent && item.type === "song" &&
      (type !== "all" || effectiveFilter === "all" || effectiveFilter === "song");
    const hasOverflowActions = canViewSongDetails || canEdit || canAttachToPlan || canDeleteItem ||
      Boolean(item.matchedWords && showLibraryControls);
    return getCompactActionWidths(
      allowAdd && searchResultsAreCurrent,
      Boolean(hasOverflowActions),
    );
  };
  const getCompactMetadataForItem = (item: filteredItemsListType) => {
    const songDocument = docsById.get(item._id);
    return getCompactItemLibraryMetadata({
      sortField,
      auditDisplay: showLibraryControls ? getItemLibraryAuditDisplay(songDocument) : undefined,
      artistName: songArtistById.get(item._id),
      songKey: songDocument?.songMetadata?.key,
      arrangementCount: songDocument?.arrangements?.length,
    });
  };

  useEffect(() => {
    externalSearchRequestIdRef.current += 1;
    setExternalSearchQuery("");
    setExternalSearchResults([]);
    setExternalSearchError("");
    setExternalSearchResultsOwnerKey("");
    setIsExternalSearchLoading(false);
  }, [externalSearchOwnerKey]);

  useEffect(() => {
    if (!externalSearchQuery || externalSearchQuery === normalizedExternalSearchValue) return;

    externalSearchRequestIdRef.current += 1;
    setExternalSearchQuery("");
    setExternalSearchResults([]);
    setExternalSearchError("");
    setExternalSearchResultsOwnerKey("");
    setIsExternalSearchLoading(false);
  }, [externalSearchQuery, normalizedExternalSearchValue]);

  useEffect(() => {
    if (!songToOpen) return;
    setViewSongInitialMode("view");
    setViewSectionsSongId(songToOpen.songId);
  }, [songToOpen]);

  const displayRows = useMemo<FilteredItemsVirtualRow[]>(() => {
    const rows: FilteredItemsVirtualRow[] = [];

    if (showExternalSearch && externalSearchQuery &&
      externalSearchQuery === normalizedExternalSearchValue &&
      externalSearchResultsOwnerKey === externalSearchOwnerKey) {
      if (isExternalSearchLoading) {
        rows.push({ kind: "external-loading" });
      } else {
        rows.push({ kind: "external-section-header" });
        if (externalSearchError) {
          rows.push({ kind: "external-error", message: externalSearchError });
        } else if (externalSearchResults.length === 0) {
          rows.push({ kind: "external-empty" });
        } else {
          for (const candidate of externalSearchResults) {
            rows.push({ kind: "external", candidate });
          }
        }

        rows.push({ kind: "external-section-footer" });
      }
    }

    orderedFilteredList.forEach((item) => {
      rows.push({ kind: "library", item, libraryIndex: librarySourceIndices.get(item) ?? -1 });
    });

    if (orderedFilteredList.length === 0 && !isLoading && searchResultsAreCurrent) {
      rows.push({
        kind: "library-empty",
        state: libraryError
          ? "unavailable"
          : searchValue.trim()
            ? "no-results"
            : listForFilter.length === 0
              ? "empty"
              : "no-results",
      });
    }

    return rows;
  }, [
    showExternalSearch,
    externalSearchQuery,
    isExternalSearchLoading,
    externalSearchError,
    externalSearchResults,
    externalSearchResultsOwnerKey,
    externalSearchOwnerKey,
    normalizedExternalSearchValue,
    isLoading,
    librarySourceIndices,
    libraryError,
    listForFilter.length,
    orderedFilteredList,
    searchResultsAreCurrent,
    searchValue,
  ]);

  const displayRowKinds = useMemo(
    () => displayRows.map((row) => row.kind),
    [displayRows],
  );

  const displayRowsRef = useRef(displayRows);
  displayRowsRef.current = displayRows;

  const showWordsRef = useRef(showWords);
  showWordsRef.current = showWords;

  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => listScrollRef.current,
    getItemKey: (index) => {
      const row = displayRowsRef.current[index];
      if (!row) return index;
      if (row.kind === "external-section-header") {
        return `external-section-header:${externalSearchQuery}`;
      }
      if (row.kind === "external-section-footer") {
        return `external-section-footer:${externalSearchQuery}`;
      }
      if (row.kind === "external-loading") return "external-loading";
      if (row.kind === "external-error") return "external-error";
      if (row.kind === "external-empty") return "external-empty";
      if (row.kind === "library-empty") return `library-empty:${row.state}`;
      if (row.kind === "external") return getExternalCandidateKey(row.candidate);
      return getLibraryItemVirtualKey(row.item, showWordsRef.current);
    },
    estimateSize: (index) => {
      const row = displayRowsRef.current[index];
      if (!row) return COLLAPSED_FILTERED_ITEM_ROW_HEIGHT;
      if (row.kind === "external-section-header") {
        return EXTERNAL_SECTION_HEADER_HEIGHT;
      }
      if (row.kind === "external-section-footer") {
        return EXTERNAL_SECTION_FOOTER_HEIGHT;
      }
      if (
        row.kind === "external-loading" ||
        row.kind === "external-error" ||
        row.kind === "external-empty" ||
        row.kind === "library-empty"
      ) {
        return EXTERNAL_STATUS_ROW_HEIGHT;
      }
      if (row.kind === "external") {
        return EXTERNAL_RESULT_ROW_HEIGHT;
      }
      return estimateFilteredItemRowHeight(row.item, showWordsRef.current, {
        hasArtist: Boolean(songArtistById.get(row.item._id)),
        compactLayout,
        selectionMode: showSelectionControls,
        libraryWidth,
        compactActionWidths: getCompactActionWidthsForItem(row.item),
        compactMetadata: compactLayout ? getCompactMetadataForItem(row.item) : undefined,
      });
    },
    gap: 0,
    overscan: 5,
    initialRect: { width: 0, height: 600 },
  });

  useEffect(() => {
    virtualizer.measure();
  }, [
    allowAdd,
    allowDelete,
    compactLayout,
    docsById,
    displayRows,
    isSelectionContext,
    libraryWidth,
    searchResultsAreCurrent,
    songArtistById,
    sortField,
    showSelectionControls,
    virtualizer,
  ]);

  const viewSongDoc = useMemo(() => {
    if (!viewSectionsSongId || (type !== "song" && effectiveFilter !== "song" && effectiveFilter !== "all")) return null;
    const doc = allDocs.find(
      (d) => d._id === viewSectionsSongId && d.type === "song",
    );
    return doc ?? null;
  }, [viewSectionsSongId, allDocs, effectiveFilter, type]);
  const songDetailsOpen = Boolean(viewSectionsSongId && viewSongDoc);

  useEffect(() => {
    onSongDetailsVisibilityChange?.(songDetailsOpen);
  }, [onSongDetailsVisibilityChange, songDetailsOpen]);

  useEffect(() => {
    if (isStandaloneSongLibrary && location.pathname === "/song-library/create") {
      setViewSectionsSongId(null);
    }
  }, [isStandaloneSongLibrary, location.pathname]);
  const [customItemForDetails, setCustomItemForDetails] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const customDocumentById = customItemForDetails
    ? docsById.get(customItemForDetails.id)
    : undefined;
  const viewCustomDocument =
    customDocumentById?.type === "free" ? customDocumentById : null;

  useEffect(() => {
    transferActions?.updateDeletionSessionIdentity({
      db,
      contentSessionToken: db ? getContentDatabaseSessionToken(db.name) : null,
    });
  }, [db, transferActions]);
  const libraryItemNoun = effectiveFilter === "song"
    ? "songs"
    : effectiveFilter === "free"
      ? "custom items"
      : effectiveFilter === "timer"
        ? "timers"
        : "items";
  const libraryItemSingular = effectiveFilter === "song"
    ? "song"
    : effectiveFilter === "free"
      ? "custom item"
      : effectiveFilter === "timer"
        ? "timer"
        : "item";
  const libraryLoadingDescription = effectiveFilter === "song"
    ? "songs saved on this device"
    : `${libraryItemNoun} saved on this device`;
  const outlineOwnerKey = useSelector((state) => state.undoable?.present?.itemList?.outlineOwnerKey);
  const outlineId = useSelector((state) => state.undoable?.present?.itemList?.loadedOutlineId);
  const allowCreateAndExternal = showCreateAndExternal ??
    (!isSelectionContext && canMutateLibrary);

  const searchItems = useMemo(
    () => (rawSearchValue: string, filter: LibraryFilter = effectiveFilter) =>
      filterAndSortItemsForSearch(list, allDocs, rawSearchValue, filter),
    [list, allDocs, effectiveFilter],
  );

  useEffect(() => {
    setSelectionState((current) => current.scopeKey === selectionScopeKey
      ? current
      : { scopeKey: selectionScopeKey, ids: new Set<string>() });
    setDeleteConfirmation(null);
  }, [selectionScopeKey]);

  useEffect(() => {
    if (showSelectionControls) return;
    setSelectionState({ scopeKey: selectionScopeKey, ids: new Set<string>() });
  }, [selectionScopeKey, showSelectionControls]);

  useEffect(() => {
    const currentIds = new Set(filteredList.map((item) => item._id));
    setSelectionState((current) => {
      if (current.scopeKey !== selectionScopeKey) {
        return { scopeKey: selectionScopeKey, ids: new Set<string>() };
      }
      const nextIds = new Set([...current.ids].filter((id) => currentIds.has(id)));
      if (nextIds.size === current.ids.size) return current;
      return { ...current, ids: nextIds };
    });
  }, [filteredList, selectionScopeKey]);

  // Debounced search effect
  useEffect(() => {
    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current);
      searchDebounceTimerRef.current = null;
    }
    if (!searchValue.trim()) {
      setDebouncedSearchValue("");
      return undefined;
    }
    const timeout = window.setTimeout(() => {
      searchDebounceTimerRef.current = null;
      setDebouncedSearchValue(searchValue);
    }, 250);
    searchDebounceTimerRef.current = timeout;
    return () => {
      window.clearTimeout(timeout);
      if (searchDebounceTimerRef.current === timeout) {
        searchDebounceTimerRef.current = null;
      }
    };
  }, [searchValue]);

  useEffect(() => {
    setIsSearchLoading(Boolean(searchValue.trim()) && searchValue !== debouncedSearchValue);
  }, [searchValue, debouncedSearchValue]);

  // Search effect
  useEffect(() => {
    const intentChanged = searchIntentRef.current.query !== debouncedSearchValue ||
      searchIntentRef.current.filter !== effectiveFilter;
    searchIntentRef.current = { query: debouncedSearchValue, filter: effectiveFilter };
    const results = searchItems(debouncedSearchValue);
    setSearchResults({
      list: results,
      query: debouncedSearchValue,
      sourceList: list,
      sourceDocs: allDocs,
      sourceFilter: effectiveFilter,
    });
    setIsSearchLoading(false);
    if (intentChanged) listScrollRef.current?.scrollTo?.({ top: 0 });
  }, [allDocs, debouncedSearchValue, effectiveFilter, list, searchItems]);

  const captureDeletionOwner = (): DeletionOwner | null => {
    const identity = transferActions?.getCurrentDeletionSessionIdentity();
    if (!identity || !allowDelete || identity.db !== db || identity.churchId !== (churchId ?? "") ||
      identity.userId !== (userId ?? "") || identity.sessionKind !== (sessionKind ?? null)) return null;
    const firebaseDb = identity.firebaseDb && identity.firebaseChurchId === identity.churchId
      ? identity.firebaseDb
      : undefined;
    return {
      ...identity,
      firebaseDb,
      firebaseChurchId: firebaseDb ? identity.firebaseChurchId : "",
      contentSessionToken: db ? getContentDatabaseSessionToken(db.name) : null,
      outlineOwnerKey,
      outlineId,
      outlineSession: store.getState().allDocs?.session ?? 0,
    };
  };

  const isDeletionOwnerCurrent = useCallback((owner: DeletionOwner) => {
    const current = transferActions?.getCurrentDeletionSessionIdentity();
    if (!current || isViewOnlyAccess(current.access as never)) return false;
    if (
      current.db !== owner.db ||
      current.database !== owner.database ||
      current.churchId !== owner.churchId ||
      current.userId !== owner.userId ||
      current.sessionKind !== owner.sessionKind ||
      current.loginState !== owner.loginState ||
      current.contentSessionToken !== owner.contentSessionToken
    ) return false;
    if (owner.firebaseDb && (
      current.firebaseDb !== owner.firebaseDb ||
      current.firebaseChurchId !== owner.firebaseChurchId
    )) return false;
    const state = store.getState();
    return state.allDocs?.session === owner.outlineSession &&
      state.undoable?.present?.itemList?.outlineOwnerKey === owner.outlineOwnerKey &&
      state.undoable?.present?.itemList?.loadedOutlineId === owner.outlineId;
  }, [store, transferActions]);

  const createDeletionOwnerError = (owner: DeletionOwner) => {
    const current = transferActions?.getCurrentDeletionSessionIdentity();
    if (!current || isViewOnlyAccess(current.access as never)) return "You no longer have permission to complete this deletion. Refresh your access and try again.";
    if (current.db !== owner.db || current.database !== owner.database || current.churchId !== owner.churchId ||
      current.userId !== owner.userId || current.sessionKind !== owner.sessionKind ||
      current.loginState !== owner.loginState || current.contentSessionToken !== owner.contentSessionToken) {
      return "Your session changed before deletion finished. Return to the original session and retry cleanup.";
    }
    const state = store.getState();
    if (state.allDocs?.session !== owner.outlineSession ||
      state.undoable?.present?.itemList?.outlineOwnerKey !== owner.outlineOwnerKey ||
      state.undoable?.present?.itemList?.loadedOutlineId !== owner.outlineId) {
      return "The open outline changed before deletion finished. Return to the original outline and retry cleanup.";
    }
    return "The shared database session changed before cleanup finished. Return to the original session and retry.";
  };

  useEffect(() => {
    if (!deleteConfirmation) return;
    const currentIds = new Set(listForFilter.map((item) => item._id));
    const owner = deleteConfirmation.owner;
    if (!owner) {
      setDeleteConfirmation(null);
      return;
    }
    const ownerStillCurrent = allowDelete && db === owner.db &&
      (churchId ?? "") === owner.churchId && userId === owner.userId &&
      sessionKind === owner.sessionKind && outlineOwnerKey === owner.outlineOwnerKey &&
      outlineId === owner.outlineId &&
      isDeletionOwnerCurrent(owner);
    if (!ownerStillCurrent ||
      deleteConfirmation.items.some((item) => !currentIds.has(item._id))) {
      setDeleteConfirmation(null);
    }
  }, [
    allowDelete,
    churchId,
    db,
    deleteConfirmation,
    isDeletionOwnerCurrent,
    listForFilter,
    mode,
    outlineId,
    outlineOwnerKey,
    sessionKind,
    userId,
    transferActions,
  ]);

  const getDeletionMessage = (error: unknown) => {
    const message = error instanceof Error ? error.message : "";
    if (/song.*migrated|SONG_V2_DELETION_DEFERRED/i.test(message)) {
      return "This song uses the V2 format and can't be deleted yet.";
    }
    if (/not available/i.test(message)) return message;
    if (/session|original outline|shared database/i.test(message)) return message;
    if (/permission|unauthorized|forbidden|\b403\b/i.test(message)) {
      return "You no longer have permission to complete this deletion. Refresh your access and try again.";
    }
    if (/not found|\b404\b/i.test(message)) {
      return "The saved item could not be found. Refresh the library and try again.";
    }
    if (/saved item has changed/i.test(message)) return message;
    return "Could not complete this deletion. Check the connection and try again.";
  };

  const updateSelection = (id: string, selected: boolean) => {
    if (!showSelectionControls || !searchResultsAreCurrent) return;
    setSelectionState((current) => {
      const ids = current.scopeKey === selectionScopeKey
        ? new Set(current.ids)
        : new Set<string>();
      if (selected) ids.add(id);
      else ids.delete(id);
      return { scopeKey: selectionScopeKey, ids };
    });
  };

  const selectedResults = filteredList.filter((item) => selectedItemIds.has(item._id));
  const allResultsSelected = selectedResults.length > 0 && selectedResults.length === filteredList.length;
  const updateAllSelection = (selected: boolean) => {
    if (!showSelectionControls || !searchResultsAreCurrent) return;
    setSelectionState({
      scopeKey: selectionScopeKey,
      ids: selected ? new Set(filteredList.map((item) => item._id)) : new Set<string>(),
    });
  };
  const startDeletionActivity = (items: ServiceItem[], owner: DeletionOwner) => {
    if (!transferActions || !items.length) return;
    const uniqueItems = [...new Map(items.map((item) => [item._id, item])).values()];
    const entries = uniqueItems.map((item) => ({
      item,
      progress: createItemLibraryDeletionProgress(item),
      status: "queued" as "queued" | "active" | "complete" | "failed",
      error: undefined as string | undefined,
    }));
    const transferId = `item-library-deletion-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let running = false;
    let unregisterRetry: (() => void) | undefined;
    const buildTransfer = (): Transfer => {
      const completedCount = entries.filter((entry) => entry.progress.complete).length;
      const unfinishedCount = entries.length - completedCount;
      const activeEntry = entries.find((entry) => entry.status === "active");
      const errors = entries.flatMap((entry) => entry.error ? [`${entry.item.name}: ${entry.error}`] : []);
      const status: Transfer["status"] = unfinishedCount === 0
        ? "complete"
        : running
          ? "active"
          : completedCount > 0
            ? "partial"
            : "failed";
      return {
        id: transferId,
        type: "Item library deletion",
        name: entries.length === 1 ? entries[0].item.name : `${entries.length} library items`,
        status,
        progress: entries.length ? (completedCount / entries.length) * 100 : 100,
        phase: {
          key: status,
          label: status === "complete" ? "Deletion complete" : running ? "Deleting library items" : "Deletion needs attention",
          ...(running ? { current: completedCount + 1, total: entries.length } : {}),
        },
        detail: activeEntry
          ? `Deleting ${activeEntry.item.name}`
          : status === "complete"
            ? `${completedCount} ${completedCount === 1 ? "item deleted" : "items deleted"}`
            : `${completedCount} of ${entries.length} deleted; ${unfinishedCount} need attention`,
        ...(errors.length ? { error: { message: errors.join(" ") } } : {}),
        files: entries.map((entry, index) => ({
          id: `${transferId}-${index}`,
          name: entry.item.name,
          status: entry.progress.complete ? "complete" as const : entry.status,
          progress: entry.progress.complete ? 100 : entry.status === "active" ? 0 : null,
          ...(entry.error ? { error: entry.error } : {}),
        })),
        blocksUnload: unfinishedCount > 0,
        actions: unfinishedCount > 0
          ? [{ key: "retry-deletion", label: running ? "Retrying deletion..." : "Retry unfinished deletion", pending: running }]
          : [{ key: "dismiss", label: "Dismiss" }],
      };
    };
    const publish = () => transferActions.updateTransfer(buildTransfer());
    const retry = async () => {
      if (running) return;
      running = true;
      publish();
      try {
        for (const entry of entries) {
          if (entry.progress.complete) continue;
          entry.status = "active";
          entry.error = undefined;
          publish();
          try {
            await deleteLibraryItemWithProgress({
              db: owner.db,
              progress: entry.progress,
              assertSessionCanContinue: () => {
                if (!isDeletionOwnerCurrent(owner)) throw new Error(createDeletionOwnerError(owner));
              },
              isOriginalOutlineOpen: () => {
                const state = store.getState();
                return state.undoable?.present?.itemList?.outlineOwnerKey === owner.outlineOwnerKey &&
                  state.undoable?.present?.itemList?.loadedOutlineId === owner.outlineId;
              },
              removeItemFromOpenOutline: () => store.dispatch(removeItemFromListById(entry.item._id)),
              clearUndoHistory: () => store.dispatch(ActionCreators.clearHistory()),
              removeTimerFromStore: () => store.dispatch(deleteTimer(entry.item._id)),
              removeTimerFromLocalStorage: () => {
                const storedValue = localStorage.getItem("timerInfo") || "[]";
                const storedTimers: unknown = JSON.parse(storedValue);
                if (!Array.isArray(storedTimers)) throw new Error("Saved timer storage is invalid.");
                const updatedTimers = storedTimers.filter((timer) =>
                  typeof timer !== "object" || timer === null || !("id" in timer) || timer.id !== entry.item._id,
                );
                localStorage.setItem("timerInfo", JSON.stringify(updatedTimers));
              },
              removeTimerFromFirebase: owner.firebaseDb
                ? () => removeFirebaseTimerWithTransaction({
                  db: owner.firebaseDb!,
                  churchId: owner.firebaseChurchId,
                  timerId: entry.item._id,
                  isAuthorized: () => isDeletionOwnerCurrent(owner) &&
                    transferActions.getCurrentDeletionSessionIdentity().canWriteTimers,
                })
                : undefined,
              removeSongAudio: owner.churchId
                ? async (document) => {
                  await deleteSongAudioWithRetry({
                    churchId: owner.churchId,
                    songId: entry.item._id,
                    audio: document.songAudio!,
                  });
                }
                : undefined,
            });
            entry.status = "complete";
          } catch (error) {
            entry.status = "failed";
            entry.error = getDeletionMessage(error);
          }
          publish();
          if (!isDeletionOwnerCurrent(owner)) break;
        }
      } finally {
        running = false;
        publish();
        if (entries.every((entry) => entry.progress.complete)) unregisterRetry?.();
      }
    };

    transferActions.updateTransfer(buildTransfer());
    unregisterRetry = transferActions.registerTransferAction(transferId, "retry-deletion", retry);
    setDeleteConfirmation(null);
    setDeletionNotice("Deletion started. Progress and any required cleanup are available in Activity.");
    void retry();
  };

  const requestSingleDeletion = (item: ServiceItem) => {
    setDeletionNotice("");
    const owner = captureDeletionOwner();
    if (!owner) {
      setDeletionNotice("Deletion is unavailable until the original session and Activity provider are ready.");
      return;
    }
    setDeleteConfirmation({ kind: "single", items: [item], owner });
  };

  const requestBulkDeletion = () => {
    if (!showSelectionControls || !searchResultsAreCurrent || selectedResults.length === 0) return;
    setDeletionNotice("");
    const owner = captureDeletionOwner();
    if (!owner) {
      setDeletionNotice("Deletion is unavailable until the original session and Activity provider are ready.");
      return;
    }
    setDeleteConfirmation({ kind: "bulk", items: selectedResults, owner });
  };

  const confirmDeletion = () => {
    if (!deleteConfirmation) return;
    const owner = deleteConfirmation.owner;
    if (!owner || !isDeletionOwnerCurrent(owner)) {
      setDeleteConfirmation(null);
      setDeletionNotice(owner
        ? createDeletionOwnerError(owner)
        : "Deletion is unavailable until the original session and Activity provider are ready.");
      return;
    }
    startDeletionActivity(deleteConfirmation.items, owner);
  };

  const changeSearchValue = (value: string) => {
    if (value !== searchValue) {
      setSelectionState({
        scopeKey: "",
        ids: new Set<string>(),
      });
      setDeleteConfirmation(null);
    }
    setSearchValue(value);
    if (!value.trim()) {
      if (searchDebounceTimerRef.current) {
        window.clearTimeout(searchDebounceTimerRef.current);
        searchDebounceTimerRef.current = null;
      }
      setDebouncedSearchValue("");
      setSearchResults({
        list: searchItems("", effectiveFilter),
        query: "",
        sourceList: list,
        sourceDocs: allDocs,
        sourceFilter: effectiveFilter,
      });
      setIsSearchLoading(false);
      listScrollRef.current?.scrollTo?.({ top: 0 });
    }
  };

  const updateShowWords = (show: boolean, index?: number) => {
    if (index === undefined) {
      const updatedList = filteredList.map((item) => ({
        ...item,
        showWords: show,
      }));
      setFilteredList(updatedList);
      setShowWords(show);
    } else {
      const updatedList = filteredList.map((item, i) => ({
        ...item,
        showWords: i === index ? show : item.showWords,
      }));
      const allShown = updatedList.every((item) => item.showWords);
      const allHidden = updatedList.every((item) => !item.showWords);
      if (allShown) setShowWords(true);
      if (allHidden) setShowWords(false);
      setFilteredList(updatedList);
    }
  };

  const createSongFromExternalResult = (candidate: NormalizedLrclibTrack) => {
    if (!canMutateLibrary) return;
    if (externalSearchResultsOwnerKey !== externalSearchOwnerKeyRef.current) return;
    const currentDraft = store.getState().createItem;
    if (hasMeaningfulCreateItemDraft(currentDraft)) {
      setDraftSeedError("Your current draft is open. Finish or close it before importing another song.");
      return;
    }
    setDraftSeedError("");
    dispatch(
      setCreateItem({
        ...initialCreateItemState,
        name: candidate.trackName,
        type: "song",
        hasUserSelectedType: true,
        text: getImportableLyricsFromTrack(candidate),
        songArtist: candidate.artistName,
        songAlbum: candidate.albumName || "",
        songMetadata: createSongMetadataFromLrclib(candidate),
        draftOwnerKey: seededDraftOwnerKey,
        lyricsImportCandidates: [],
        lyricsImportError: "",
      }),
    );
    if (onCreateFromExternal) {
      onCreateFromExternal(candidate);
      return;
    }
    navigate(`${controllerBasePath}/create`);
  };

  const renderDisplayRow = (row: FilteredItemsVirtualRow, rowIndex: number) => {
    const sectionPosition = getExternalSectionPosition(rowIndex, displayRowKinds);

    if (row.kind === "external-section-header") {
      return (
        <div
          role="listitem"
          className={cn(
            "px-4 py-2 text-center",
            alternatingAdminListRowBg(rowIndex),
            getExternalSectionClassName(sectionPosition),
          )}
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-cyan-200/80">
            Online song matches
          </p>
          <p className="text-sm text-gray-400">
            Song title matches for &ldquo;{externalSearchQuery}&rdquo;
          </p>
        </div>
      );
    }

    if (row.kind === "external-section-footer") {
      return (
        <div
          role="separator"
          aria-label="End of search results"
          className="mb-3 flex items-center gap-3 px-3 py-2"
        >
          <div className="h-px flex-1 bg-cyan-500/25" />
          <span className="shrink-0 text-xs text-gray-400">End of search results</span>
          <div className="h-px flex-1 bg-cyan-500/25" />
        </div>
      );
    }

    if (row.kind === "external-loading") {
      return (
        <div
          role="listitem"
          className={cn(
            "flex items-center justify-center gap-2 px-4 py-6 text-sm text-gray-300",
            alternatingAdminListRowBg(rowIndex),
            getExternalSectionClassName(sectionPosition),
          )}
        >
          <Spinner />
          <span>Searching online by song title...</span>
        </div>
      );
    }

    if (row.kind === "external-error") {
      return (
        <div
          role="listitem"
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm text-red-200",
            alternatingAdminListRowBg(rowIndex),
            getExternalSectionClassName(sectionPosition),
          )}
        >
          <p>{row.message}</p>
          <Button type="button" variant="tertiary" onClick={() => void searchExternalLyrics()}>
            Retry online search
          </Button>
        </div>
      );
    }

    if (row.kind === "library-empty") {
      const emptyTitle = row.state === "unavailable"
        ? `Your ${libraryItemNoun} are temporarily unavailable.`
        : row.state === "no-results"
          ? `No ${libraryItemNoun} match your search.`
          : `No ${libraryItemNoun} in your library yet.`;
      const emptyDescription = row.state === "unavailable"
        ? `Retry the library sync to load your saved ${libraryItemNoun}.`
        : row.state === "no-results"
          ? effectiveFilter === "song"
            ? "Try another title, artist, or lyric."
            : "Try another search."
          : allowCreateAndExternal
            ? effectiveFilter === "song"
              ? "Create or import your first song."
              : `Create your first ${libraryItemNoun.replace(/s$/, "")}.`
            : `Your saved ${libraryItemNoun} will appear here when they are available.`;
      return (
        <div
          role="listitem"
          className={cn("px-4 py-6 text-center", alternatingAdminListRowBg(rowIndex))}
        >
          <p className="text-sm font-medium text-gray-200">{emptyTitle}</p>
          <p className="mt-1 text-sm text-gray-400">{emptyDescription}</p>
          {row.state === "unavailable" && onRetryLibrarySync ? (
            <Button type="button" variant="tertiary" className="mt-3" onClick={onRetryLibrarySync}>
              Retry library sync
            </Button>
          ) : row.state === "no-results" ? (
            <Button type="button" variant="tertiary" className="mt-3" onClick={() => setSearchValue("")}>
              Clear search
            </Button>
          ) : null}
        </div>
      );
    }

    if (row.kind === "external-empty") {
      return (
        <p
          role="listitem"
          className={cn(
            "px-4 py-3 text-sm text-gray-400",
            alternatingAdminListRowBg(rowIndex),
            getExternalSectionClassName(sectionPosition),
          )}
        >
          No online song matches found.
        </p>
      );
    }

    if (row.kind === "external") {
      return (
        <ExternalLyricsResultItem
          index={rowIndex}
          candidate={row.candidate}
          searchValue={normalizedExternalSearchValue}
          sectionPosition={sectionPosition}
          onCreateSong={createSongFromExternalResult}
          onViewLyrics={setViewExternalLyricsCandidate}
          canImport={canMutateLibrary}
        />
      );
    }

    if (row.kind === "library") {
      return renderFilteredItem(row.item, rowIndex, row.libraryIndex);
    }
    return null;
  };

  const renderFilteredItem = (
    item: filteredItemsListType,
    rowIndex: number,
    libraryIndex: number,
  ) => {
    const songDocument = docsById.get(item._id);
    const canAttachToPlan = isStandaloneSongLibrary &&
      Boolean(onAddSongToServicePlan) &&
      searchResultsAreCurrent &&
      item.type === "song" &&
      songDocument?.type === "song";
    const stackCompactActions = compactLayout && showLibraryControls &&
      getCompactFilteredItemActionLayout(
        libraryWidth,
        showSelectionControls,
        getCompactActionWidthsForItem(item),
      ).stackActions;
    const canEditSong = searchResultsAreCurrent && !isSelectionContext &&
      item.type === "song" && canMutateLibrary;
    const canDeleteItem = allowDelete && searchResultsAreCurrent;
    const canAddItem = allowAdd && searchResultsAreCurrent;
    const auditDisplay = showLibraryControls
      ? getItemLibraryAuditDisplay(songDocument)
      : undefined;
    return (
      <FilteredItem
      key={item._id}
      item={item}
      index={rowIndex}
      showWords={item.showWords ?? showWords}
      updateShowWords={updateShowWords}
      addItemToList={
        onAddItem
          ? (_item) => onAddItem(_item)
          : (_item) => dispatch(addItemToItemList(_item))
      }
      setItemToBeDeleted={requestSingleDeletion}
      searchValue={filteredSearchValue}
      artistName={songArtistById.get(item._id)}
      songKey={songDocument?.songMetadata?.key}
      arrangementCount={songDocument?.arrangements?.length}
      compactSortField={sortField}
      canMutateLibrary={canMutateLibrary && searchResultsAreCurrent}
      showAddButton={canAddItem}
      showDelete={canDeleteItem}
      addButtonLabel={addButtonLabel}
      useDetailsGrid={useDetailsGrid}
      libraryColumns={showLibraryControls}
      selectionMode={showSelectionControls}
      selected={selectedItemIds.has(item._id)}
      selectionDisabled={!searchResultsAreCurrent}
      onSelectionChange={(selected) => updateSelection(item._id, selected)}
      auditDisplay={auditDisplay}
      compactLayout={compactLayout}
      stackCompactActions={stackCompactActions}
      compactAddAction={compactAddAction}
      standaloneLibrary={isSongLibrary}
      onViewDetails={
        searchResultsAreCurrent &&
        (item.type === "song" || item.type === "free") &&
        (type !== "all" || effectiveFilter === "all" || effectiveFilter === item.type)
          ? () => {
            if (item.type === "song") {
              setViewSongInitialMode("view");
              setViewSectionsSongId(item._id);
            } else {
              setCustomItemForDetails({ id: item._id, name: item.name });
            }
          }
          : undefined
      }
      onEdit={
        canEditSong
          ? () => {
            setViewSongInitialMode("edit");
            setViewSectionsSongId(item._id);
          }
          : undefined
      }
      onAddToServicePlan={canAttachToPlan && songDocument
        ? () => onAddSongToServicePlan?.(songDocument)
        : undefined}
      viewDetailsAriaLabel={`View ${item.type === "song" ? "song" : "custom item"} details for ${item.name}`}
      libraryIndex={libraryIndex}
      />
    );
  };

  const searchExternalLyrics = async () => {
    if (!normalizedExternalSearchValue) {
      setExternalSearchError("Enter a song title to search online.");
      return;
    }

    const requestId = ++externalSearchRequestIdRef.current;
    const ownerKey = externalSearchOwnerKeyRef.current;

    const cacheKey = normalizedExternalSearchValue.toLowerCase();
    const cachedResults = externalSearchCacheRef.current.get(cacheKey);

    setExternalSearchError("");
    setExternalSearchQuery(normalizedExternalSearchValue);
    setExternalSearchResultsOwnerKey(ownerKey);
    listScrollRef.current?.scrollTo?.({ top: 0 });

    if (cachedResults) {
      setExternalSearchResults(cachedResults);
      setIsExternalSearchLoading(false);
      return;
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setExternalSearchResults([]);
      setExternalSearchError("You're offline. You can still search your downloaded songs. Reconnect to search online.");
      setIsExternalSearchLoading(false);
      return;
    }

    setIsExternalSearchLoading(true);
    setExternalSearchResults([]);

    try {
      const results = await searchLrclibTracks({
        trackName: normalizedExternalSearchValue,
      });
      externalSearchCacheRef.current.set(cacheKey, results);
      if (requestId !== externalSearchRequestIdRef.current ||
        ownerKey !== externalSearchOwnerKeyRef.current) return;
      setExternalSearchResults(results);
      setExternalSearchResultsOwnerKey(ownerKey);
    } catch (error) {
      console.error("External lyrics search failed:", error);
      if (requestId !== externalSearchRequestIdRef.current ||
        ownerKey !== externalSearchOwnerKeyRef.current) return;
      setExternalSearchResults([]);
      setExternalSearchResultsOwnerKey(ownerKey);
      setExternalSearchError(
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "You're offline. You can still search your downloaded songs. Reconnect to search online."
          : "Online search is unavailable right now. Retry without changing your search.",
      );
    } finally {
      if (requestId === externalSearchRequestIdRef.current &&
        ownerKey === externalSearchOwnerKeyRef.current) {
        setIsExternalSearchLoading(false);
      }
    }
  };

  const changeLibraryFilter = (filter: LibraryFilter) => {
    if (filter === effectiveFilter) return;
    setSelectionState({ scopeKey: "", ids: new Set<string>() });
    setDeleteConfirmation(null);
    onLibraryFilterChange?.(filter);
    setSearchResults({
      list: searchItems(searchValue, filter),
      query: searchValue,
      sourceList: list,
      sourceDocs: allDocs,
      sourceFilter: filter,
    });
    setDebouncedSearchValue(searchValue);
    setIsSearchLoading(false);
    listScrollRef.current?.scrollTo?.({ top: 0 });
  };
  const createLabel = getCreateLabel(type, effectiveFilter, label);
  const isSongLibrary = usageContext === "standalone-song-library";
  let defaultCreateActionLabel = `New ${createLabel}`;
  if (createLabel === "song") defaultCreateActionLabel = "New song";
  if (isSongLibrary) defaultCreateActionLabel = "Create song";
  const createActionLabel = createButtonLabel ?? defaultCreateActionLabel;
  const createButtonText = createButtonLabel ?? (
    isSongLibrary || !compactLayout ? createActionLabel : "New"
  );
  const mobileSortValue = sortOverride
    ? `${sortOverride}:${sortDirection}`
    : "default";
  const mobileSortLabel = (() => {
    if (!sortOverride) return searchValue.trim() ? "Relevance" : "Default order";
    if (sortOverride === "relevance") return "Relevance";
    if (sortOverride === "name") {
      return sortDirection === "ascending" ? "Name A–Z" : "Name Z–A";
    }
    if (sortOverride === "updatedAt") {
      return sortDirection === "ascending" ? "Oldest updated" : "Newest updated";
    }
    if (sortOverride === "updatedBy") {
      return sortDirection === "ascending" ? "Updated by A–Z" : "Updated by Z–A";
    }
    return sortDirection === "ascending" ? "Created oldest" : "Created newest";
  })();
  const compactSortButtonLabel = libraryWidth > 0 && libraryWidth < 280
    ? sortOverride === "name"
      ? sortDirection === "ascending" ? "Name ↑" : "Name ↓"
      : sortOverride === "updatedAt"
        ? sortDirection === "ascending" ? "Updated ↑" : "Updated ↓"
        : sortOverride === "updatedBy"
          ? sortDirection === "ascending" ? "Author A–Z" : "Author Z–A"
          : sortOverride === "relevance" || searchValue.trim()
            ? "Relevance"
            : "Default"
    : mobileSortLabel;
  const libraryResultsCountLabel = searchValue.trim()
    ? filteredList.length === 1
      ? `1 ${libraryItemSingular} found`
      : `${filteredList.length} results`
    : `${filteredList.length} ${filteredList.length === 1 ? libraryItemSingular : libraryItemNoun}`;
  const hasLyricMatches = Boolean(
    searchValue.trim() &&
    searchResultsAreCurrent &&
    filteredList.some((item) => item.matchedWords),
  );
  const createLink = isSongLibrary
    ? "/song-library/create"
    : type === "all" && effectiveFilter === "all"
      ? `${controllerBasePath}/create`
      : `${controllerBasePath}/create?type=${type === "all" ? effectiveFilter : type}&name=${encodeURI(searchValue)}`;
  const confirmationItemCount = deleteConfirmation?.items.length ?? 0;
  const confirmationItemName = deleteConfirmation?.kind === "bulk"
    ? `${confirmationItemCount} selected ${confirmationItemCount === 1 ? "item" : "items"}`
    : deleteConfirmation?.items[0]?.name;
  const deleteWarning = "This is permanent. Matching occurrences will be removed from the open outline and undo history will be cleared. Other saved outlines remain separate.";

  return (
    <div
      className={cn(
        "flex h-full min-w-0 w-full max-w-none flex-col items-stretch px-1 py-2 sm:px-2 sm:py-3",
        className,
      )}
    >
      {draftSeedError ? (
        <p className="mx-2 rounded-md border border-amber-300/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
          {draftSeedError}
        </p>
      ) : null}
      <DeleteModal
        isOpen={!!deleteConfirmation}
        onClose={() => setDeleteConfirmation(null)}
        onConfirm={confirmDeletion}
        itemName={confirmationItemName}
        title={deleteConfirmation?.kind === "bulk" ? "Delete selected items" : "Confirm Deletion"}
        message="Delete"
        warningMessage={deleteWarning}
        confirmText={deleteConfirmation?.kind === "bulk" ? "Delete selected" : "Delete Forever"}
      />
      <ViewSongSectionsDrawer
        song={viewSongDoc}
        isOpen={Boolean(viewSectionsSongId && viewSongDoc)}
        searchHighlight={filteredSearchValue}
        initialMode={viewSongInitialMode}
        allowEditing={!isSelectionContext && canEditSongContent(access)}
        standaloneLibrary={isStandaloneSongLibrary}
        onAddToServicePlan={isStandaloneSongLibrary && onAddSongToServicePlan
          ? onAddSongToServicePlan
          : undefined}
        onClose={() => {
          setViewSongInitialMode("view");
          setViewSectionsSongId(null);
        }}
      />
      <ServicePlanCustomDocumentPreviewDialog
        document={viewCustomDocument}
        unavailableName={
          customItemForDetails && !viewCustomDocument
            ? customItemForDetails.name
            : undefined
        }
        onClose={() => setCustomItemForDetails(null)}
      />
      <ViewExternalLyricsDrawer
        candidate={viewExternalLyricsCandidate}
        isOpen={Boolean(viewExternalLyricsCandidate)}
        isMobile={isMobile}
        searchHighlight={normalizedExternalSearchValue}
        onClose={() => setViewExternalLyricsCandidate(null)}
      />
      {!hideHeading ? (
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="min-w-0 shrink-0 text-lg font-semibold sm:text-xl">{heading}</h2>
          <SongSearchInput
            value={searchValue}
            disabled={isLoading}
            onChange={changeSearchValue}
            label={isStandaloneSongLibrary ? "Search songs" : "Search"}
            hideLabel
            labelClassName={searchLabelClassName}
            inputClassName={searchInputClassName}
            className="text-base flex min-w-[min(100%,12rem)] flex-1 gap-2 items-center"
            placeholder="Search titles, artists, or lyrics"
            showSearchIconWhenEmpty
          />
          {hasLyricMatches ? (
            <Button
              type="button"
              variant="tertiary"
              className="min-h-[32px] shrink-0 max-md:min-h-[44px]"
              aria-expanded={showWords}
              onClick={() => updateShowWords(!showWords)}
              svg={WholeWord}
            >
              {showWords ? "Hide lyrics" : "Show lyrics"}
            </Button>
          ) : null}
          {allowCreateAndExternal && onCreateNew ? (
            <Button
              variant="primary"
              className="min-h-[32px] shrink-0 max-md:min-h-[44px]"
              svg={FilePlus}
              aria-label={createActionLabel}
              onClick={onCreateNew}
            >
              {createButtonText}
            </Button>
          ) : allowCreateAndExternal ? (
            <Button
              variant="primary"
              className="min-h-[32px] shrink-0 max-md:min-h-[44px]"
              svg={FilePlus}
              component="link"
              to={createLink}
              aria-label={createActionLabel}
            >
              {createButtonText}
            </Button>
          ) : null}
        </div>
      ) : null}
      {hideHeading ? (
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
          <SongSearchInput
            value={searchValue}
            disabled={isLoading}
            onChange={changeSearchValue}
            label={isStandaloneSongLibrary ? "Search songs" : "Search"}
            hideLabel
            labelClassName={searchLabelClassName}
            inputClassName={searchInputClassName}
            className="text-base flex min-w-[min(100%,12rem)] flex-1 gap-2 items-center"
            placeholder="Search titles, artists, or lyrics"
            showSearchIconWhenEmpty
          />
          {hasLyricMatches ? (
            <Button
              type="button"
              variant="tertiary"
              className="min-h-[32px] shrink-0 max-md:min-h-[44px]"
              aria-expanded={showWords}
              onClick={() => updateShowWords(!showWords)}
              svg={WholeWord}
            >
              {showWords ? "Hide lyrics" : "Show lyrics"}
            </Button>
          ) : null}
          {allowCreateAndExternal && onCreateNew ? (
            <Button
              variant="primary"
              className="min-h-[32px] shrink-0 max-md:min-h-[44px]"
              svg={FilePlus}
              aria-label={createActionLabel}
              onClick={onCreateNew}
            >
              {createButtonText}
            </Button>
          ) : allowCreateAndExternal ? (
            <Button
              variant="primary"
              className="min-h-[32px] shrink-0 max-md:min-h-[44px]"
              svg={FilePlus}
              component="link"
              to={createLink}
              aria-label={createActionLabel}
            >
              {createButtonText}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="mb-2 flex w-full flex-wrap items-center gap-x-3 gap-y-1">
        {searchResultsAreCurrent && !isLoading && !(compactLayout && showLibraryControls) ? (
          <p className="text-xs text-gray-400" role="status" aria-live="polite">
            {libraryResultsCountLabel}
          </p>
        ) : null}
        {showExternalSearch && normalizedExternalSearchValue ? (
          <Button
            type="button"
            variant={searchResultsAreCurrent && filteredList.length === 0 ? "primary" : "tertiary"}
            className="min-h-[32px] max-md:min-h-[44px]"
            svg={Search}
            color="#22d3ee"
            aria-label="Search online by song title"
            title="Search online for matching song titles"
            onClick={searchExternalLyrics}
            disabled={isExternalSearchLoading}
          >
            {isExternalSearchLoading ? "Searching online..." : "Search online"}
          </Button>
        ) : null}
        {showSelectionControls && selectedResults.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Selection actions">
            <span className="mr-1 text-xs text-gray-300" role="status" aria-live="polite">
              {selectedResults.length} selected
            </span>
            <Button
              type="button"
              variant="tertiary"
              className="min-h-[32px] px-2 max-md:min-h-[44px]"
              onClick={() => updateAllSelection(false)}
            >
              Clear selection
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-[32px] px-2 max-md:min-h-[44px]"
              disabled={!searchResultsAreCurrent}
              onClick={requestBulkDeletion}
            >
              Delete selected ({selectedResults.length})
            </Button>
          </div>
        ) : null}
        {deletionNotice ? (
          <p className="w-full text-sm text-gray-200" role="status" aria-live="polite">
            {deletionNotice}
          </p>
        ) : null}
      </div>
      {isBackgroundSyncing ? (
        <p className="mb-2 rounded-md border border-cyan-300/20 bg-cyan-500/5 px-3 py-2 text-sm text-cyan-100" role="status" aria-live="polite">
          {typeof navigator !== "undefined" && navigator.onLine === false
            ? `Showing ${libraryLoadingDescription}. WorshipSync will reconnect to sync.`
            : `Showing saved ${libraryItemNoun} while WorshipSync syncs in the background.`}
        </p>
      ) : null}
      {libraryError && listForFilter.length > 0 ? (
        <p className="mb-2 rounded-md border border-amber-300/25 bg-amber-500/5 px-3 py-2 text-sm text-amber-100" role="status">
          Your saved {libraryItemNoun} are available. Library sync will retry in the background.
        </p>
      ) : null}
      {isStandaloneSongLibrary && !canMutateLibrary ? (
        <p className="mb-2 rounded-md border border-gray-500/30 bg-gray-500/5 px-3 py-2 text-sm text-gray-300" role="status">
          Read-only access. You can browse song details; editing is unavailable.
        </p>
      ) : null}
      {type === "all" && onLibraryFilterChange ? (
        <div
          role="group"
          aria-label="Item type filters"
          className="mb-2 flex w-full flex-wrap items-center justify-start gap-1"
        >
          {([
            ["all", "All Items"],
            ["song", "Songs"],
            ["free", "Custom"],
            ["timer", "Timers"],
          ] as const).map(([filter, title]) => (
            <Button
              key={filter}
              type="button"
              variant="tertiary"
              isSelected={effectiveFilter === filter}
              aria-pressed={effectiveFilter === filter}
              className={cn(
                "min-h-[32px] max-md:min-h-[44px] border px-3 py-1 text-sm",
                effectiveFilter === filter
                  ? "border-cyan-300/50 bg-cyan-500/20 text-cyan-100 shadow-inner"
                  : "border-transparent text-gray-300 hover:border-gray-500 hover:bg-gray-500/20",
              )}
              onClick={() => changeLibraryFilter(filter)}
            >
              {title}
            </Button>
          ))}
        </div>
      ) : null}
      {pinnedTopContent && (
        <div className="mb-2 px-1 sm:px-2">{pinnedTopContent}</div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {(isSearchLoading || !searchResultsAreCurrent) && filteredList.length > 0 && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-gray-800/35">
            <span className="flex items-center gap-2 rounded bg-gray-900/90 px-3 py-2 text-sm text-gray-200">
              <Spinner /> Updating song results...
            </span>
          </div>
        )}
        {showLibraryControls && !isLoading && !compactLayout ? (
          <div
            className={cn(
              "mx-1 grid items-center gap-2 overflow-y-hidden border-b border-gray-700 bg-gray-950 px-4 py-1 text-gray-300 sm:mx-2",
              showSelectionControls
                ? FILTERED_LIBRARY_SELECTION_GRID_COLUMNS
                : FILTERED_LIBRARY_GRID_COLUMNS,
            )}
            style={{ marginRight: 8 + libraryScrollbarGutterWidth }}
            role="group"
            aria-label="Sort library results by column"
          >
            {showSelectionControls ? (
              <Checkbox
                label={`Select all matching ${libraryItemNoun}`}
                hideLabel
                checked={allResultsSelected ? true : selectedResults.length > 0 ? "indeterminate" : false}
                onCheckedChange={updateAllSelection}
                aria-label={`Select all matching ${libraryItemNoun}`}
                disabled={!searchResultsAreCurrent || filteredList.length === 0}
                className="col-start-1 row-start-1 flex size-8 items-center justify-center"
              />
            ) : null}
            <span
              className={cn("flex items-center justify-center", showSelectionControls ? "col-start-2" : "col-start-1")}
              role="img"
              aria-label="Type"
              title="Type"
            >
              <Tag size={14} aria-hidden="true" />
            </span>
            <SortableColumnButton
              label="Name"
              ariaLabel={sortOverride === "name" ? `Name, sorted ${sortDirection}` : "Sort by Name"}
              direction={sortOverride === "name" ? sortDirection : undefined}
              onClick={() => changeLibrarySort("name")}
            />
            <SortableColumnButton
              label="Updated"
              ariaLabel={sortOverride === "updatedAt" ? `Updated, sorted ${sortDirection}` : "Sort by Updated"}
              direction={sortOverride === "updatedAt" ? sortDirection : undefined}
              onClick={() => changeLibrarySort("updatedAt")}
            />
            <SortableColumnButton
              label="Updated by"
              ariaLabel={sortOverride === "updatedBy" ? `Updated by, sorted ${sortDirection}` : "Sort by Updated by"}
              direction={sortOverride === "updatedBy" ? sortDirection : undefined}
              onClick={() => changeLibrarySort("updatedBy")}
            />
            <span aria-hidden="true" />
          </div>
        ) : null}
        {showLibraryControls && compactLayout ? (
          <div
            data-testid="filtered-items-compact-header"
            className={cn(
              "mx-1 grid shrink-0 items-center gap-1 border-b border-gray-700 bg-gray-950/80 text-gray-300",
              FILTERED_COMPACT_LIBRARY_ROW_PADDING,
              showSelectionControls
                ? FILTERED_COMPACT_LIBRARY_SELECTION_HEADER_GRID_COLUMNS
                : FILTERED_COMPACT_LIBRARY_HEADER_GRID_COLUMNS,
            )}
            style={{ marginRight: 8 + libraryScrollbarGutterWidth }}
            role="group"
            aria-label="Compact library controls"
          >
            {showSelectionControls ? (
              <Checkbox
                checked={allResultsSelected ? true : selectedResults.length > 0 ? "indeterminate" : false}
                onCheckedChange={updateAllSelection}
                aria-label={`Select all matching ${libraryItemNoun}`}
                disabled={!searchResultsAreCurrent || filteredList.length === 0}
                className="col-start-1 row-start-1 flex size-[44px] items-center justify-center"
              />
            ) : null}
            <div className={cn(
              "flex min-w-0 items-center justify-between gap-2",
              showSelectionControls ? "col-start-2" : "col-start-1",
            )}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="tertiary"
                    svg={libraryWidth > 0 && libraryWidth < 280 ? undefined : ArrowUpDown}
                    iconSize="sm"
                    className="min-h-[32px] shrink-0 max-w-full max-md:min-h-[44px]"
                    aria-label={`Sort library results, current order: ${mobileSortLabel}`}
                    title={mobileSortLabel}
                  >
                    {compactSortButtonLabel}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuRadioGroup
                    value={mobileSortValue}
                    onValueChange={(value) => {
                      if (value === "default") {
                        setLibrarySort(null);
                        return;
                      }
                      const [field, direction] = value.split(":") as [
                        ItemLibrarySortField,
                        ItemLibrarySortDirection,
                      ];
                      setLibrarySort(field, direction);
                    }}
                  >
                    <DropdownMenuRadioItem value="default">Default order</DropdownMenuRadioItem>
                    {searchValue.trim() ? (
                      <DropdownMenuRadioItem value="relevance:descending">Relevance</DropdownMenuRadioItem>
                    ) : null}
                    <DropdownMenuRadioItem value="name:ascending">Name A–Z</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="name:descending">Name Z–A</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="updatedAt:descending">Newest updated</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="updatedAt:ascending">Oldest updated</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="updatedBy:ascending">Updated by A–Z</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="updatedBy:descending">Updated by Z–A</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              {searchResultsAreCurrent && !isLoading ? (
                <p className="min-w-0 truncate text-xs text-gray-400" role="status" aria-live="polite">
                  {libraryResultsCountLabel}
                </p>
              ) : <span />}
            </div>
          </div>
        ) : null}
        <div
          ref={listScrollRef}
          data-testid="filtered-items-results"
          className="scrollbar-variable min-h-0 w-full flex-1 overflow-y-auto px-1 [scrollbar-gutter:stable] sm:px-2"
          role="list"
          aria-busy={isSearchLoading || !searchResultsAreCurrent}
          data-search-query={filteredSearchValue}
          data-library-width={libraryWidth}
          data-library-layout={compactLayout ? "compact" : "table"}
        >
          {isLoading ? (
            <div className="flex min-h-40 items-center justify-center gap-2 px-4 py-8 text-sm text-gray-300" role="status" aria-live="polite">
              <Spinner />
              <span>Loading saved songs...</span>
            </div>
          ) : null}
          {!isLoading && !searchResultsAreCurrent && filteredList.length === 0 ? (
            <div className="flex min-h-32 items-center justify-center gap-2 px-4 py-8 text-sm text-gray-300" role="status" aria-live="polite">
              <Spinner />
              <span>Updating saved song results...</span>
            </div>
          ) : null}
          <div
            className="relative"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const row = displayRows[virtualItem.index];
              return (
                <div
                  key={virtualItem.key}
                  data-index={virtualItem.index}
                  ref={virtualizer.measureElement}
                  className="absolute left-0 top-0 w-full"
                  style={{
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {row ? renderDisplayRow(row, virtualItem.index) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default FilteredItems;
