import { useEffect, useRef, useState } from "react";
import {
  Check,
  CalendarPlus,
  EllipsisVertical,
  Info,
  Pencil,
  Plus,
  Trash2,
  WholeWord,
} from "lucide-react";
import Button from "../Button/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/DropdownMenu";
import type { ServiceItem } from "../../types";
import { cn } from "../../utils/cnHelper";
import {
  getItemTypeLabel,
  iconColorMap,
  svgMap,
} from "../../utils/itemTypeMaps";
import type { filteredItemsListType } from "./FilteredItems";
import HighlightWords from "./HighlightWords";
import Checkbox from "../Checkbox/Checkbox";
import {
  getCompactItemLibraryMetadata,
  type ItemLibraryAuditDisplay,
  type ItemLibrarySortField,
} from "../../utils/itemLibraryPresentation";

export const FILTERED_COMPACT_LIBRARY_ROW_PADDING =
  "py-1 pl-2 pr-1 sm:pl-4 sm:pr-4";
export const FILTERED_COMPACT_LIBRARY_GRID_COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-1";
export const FILTERED_COMPACT_LIBRARY_SELECTION_GRID_COLUMNS =
  "grid grid-cols-[44px_minmax(0,1fr)_auto] gap-1";
export const FILTERED_COMPACT_LIBRARY_HEADER_GRID_COLUMNS =
  "grid grid-cols-[minmax(0,1fr)]";
export const FILTERED_COMPACT_LIBRARY_SELECTION_HEADER_GRID_COLUMNS =
  "grid grid-cols-[44px_minmax(0,1fr)] gap-1";

export const FILTERED_ITEM_GRID_COLUMNS =
  "grid gap-1 grid-cols-[20px_minmax(0,1fr)_9rem] md:gap-2 md:grid-cols-[20px_minmax(0,1fr)_15rem]";
export const FILTERED_DETAILS_GRID_COLUMNS =
  "grid gap-1 grid-cols-[20px_minmax(0,1fr)_9rem] md:gap-2 md:grid-cols-[20px_minmax(0,1fr)_21rem]";
export const FILTERED_LIBRARY_GRID_COLUMNS =
  "grid items-center gap-2 grid-cols-[24px_minmax(15rem,3fr)_minmax(7rem,1fr)_minmax(8rem,1fr)_14rem]";
export const FILTERED_LIBRARY_SELECTION_GRID_COLUMNS =
  "grid items-center gap-2 grid-cols-[32px_24px_minmax(15rem,3fr)_minmax(7rem,1fr)_minmax(8rem,1fr)_14rem]";

type FilteredItemProps = {
  index: number;
  /** Index in the filtered library list — used for per-item show/hide lyrics. */
  libraryIndex?: number;
  item: filteredItemsListType;
  addItemToList: (item: ServiceItem) => void;
  setItemToBeDeleted: (item: ServiceItem) => void;
  showWords: boolean;
  searchValue: string;
  updateShowWords: (showWords: boolean, index: number) => void;
  artistName?: string;
  canMutateLibrary?: boolean;
  showAddButton?: boolean;
  addButtonLabel?: string;
  showDelete?: boolean;
  onViewDetails?: () => void;
  onEdit?: () => void;
  onAddToServicePlan?: () => void;
  songKey?: string;
  arrangementCount?: number;
  viewDetailsAriaLabel?: string;
  useDetailsGrid?: boolean;
  selectionMode?: boolean;
  selected?: boolean;
  selectionDisabled?: boolean;
  onSelectionChange?: (selected: boolean) => void;
  libraryColumns?: boolean;
  auditDisplay?: ItemLibraryAuditDisplay;
  compactSortField?: ItemLibrarySortField;
  compactLayout?: boolean;
  stackCompactActions?: boolean;
  compactAddAction?: boolean;
  standaloneLibrary?: boolean;
};

const FilteredItem = ({
  index,
  libraryIndex,
  item,
  addItemToList,
  setItemToBeDeleted,
  showWords,
  searchValue,
  updateShowWords,
  artistName,
  canMutateLibrary = true,
  showAddButton,
  addButtonLabel = "Add to outline",
  showDelete,
  onViewDetails,
  onEdit,
  onAddToServicePlan,
  songKey,
  arrangementCount,
  viewDetailsAriaLabel = "View song details",
  useDetailsGrid = false,
  selectionMode = false,
  selected = false,
  selectionDisabled = false,
  onSelectionChange,
  libraryColumns = false,
  auditDisplay,
  compactSortField = "name",
  compactLayout = false,
  stackCompactActions = false,
  compactAddAction = false,
  standaloneLibrary = false,
}: FilteredItemProps) => {
  const [justAdded, setJustAdded] = useState(false);
  const addFeedbackTimeoutRef = useRef<number | null>(null);
  const canAdd = showAddButton ?? canMutateLibrary;
  const canDelete = showDelete ?? canMutateLibrary;
  const compactMetadata = getCompactItemLibraryMetadata({
    sortField: compactSortField,
    auditDisplay,
    artistName,
    songKey,
    arrangementCount,
  });

  useEffect(() => () => {
    if (addFeedbackTimeoutRef.current !== null) {
      window.clearTimeout(addFeedbackTimeoutRef.current);
    }
  }, []);

  const updateWords = () => updateShowWords(!showWords, libraryIndex ?? index);
  const addItem = (sourceItem: ServiceItem) => {
    addItemToList({
      name: sourceItem.name,
      type: sourceItem.type,
      _id: sourceItem._id,
      listId: sourceItem.listId,
      background: sourceItem.background,
    });
    setJustAdded(true);
    if (addFeedbackTimeoutRef.current !== null) {
      window.clearTimeout(addFeedbackTimeoutRef.current);
    }
    addFeedbackTimeoutRef.current = window.setTimeout(() => {
      addFeedbackTimeoutRef.current = null;
      setJustAdded(false);
    }, 2000);
  };

  const matchedWords = item.matchedWords;
  const showWordsSection = showWords && matchedWords;
  const ItemTypeIcon = svgMap.get(item.type);
  const itemTypeLabel = getItemTypeLabel(item.type);
  const hasOverflowActions = Boolean(
    (onViewDetails && item.type === "song") || onEdit || onAddToServicePlan || canDelete || (matchedWords && libraryColumns),
  );
  let rowColumns = FILTERED_ITEM_GRID_COLUMNS;
  if (useDetailsGrid) rowColumns = FILTERED_DETAILS_GRID_COLUMNS;
  if (libraryColumns) {
    if (compactLayout) {
      rowColumns = stackCompactActions
        ? selectionMode
          ? "grid grid-cols-[44px_minmax(0,1fr)] gap-x-1 gap-y-1"
          : "grid grid-cols-1 gap-y-1"
        : selectionMode
          ? FILTERED_COMPACT_LIBRARY_SELECTION_GRID_COLUMNS
          : FILTERED_COMPACT_LIBRARY_GRID_COLUMNS;
    } else {
      rowColumns = selectionMode
        ? FILTERED_LIBRARY_SELECTION_GRID_COLUMNS
        : FILTERED_LIBRARY_GRID_COLUMNS;
    }
  } else if (selectionMode && useDetailsGrid) {
    rowColumns = "grid gap-1 grid-cols-[44px_20px_minmax(0,1fr)_9rem] md:gap-2 md:grid-cols-[44px_20px_minmax(0,1fr)_21rem]";
  } else if (selectionMode) {
    rowColumns = "grid gap-1 grid-cols-[44px_20px_minmax(0,1fr)_9rem] md:gap-2 md:grid-cols-[44px_20px_minmax(0,1fr)_15rem]";
  }
  if (!libraryColumns && compactLayout) {
    rowColumns = selectionMode
      ? FILTERED_COMPACT_LIBRARY_SELECTION_GRID_COLUMNS
      : FILTERED_COMPACT_LIBRARY_GRID_COLUMNS;
  }

  const iconColumn = selectionMode ? "col-start-2" : "col-start-1";
  const nameColumn = selectionMode ? "col-start-3" : "col-start-2";
  const wideUpdatedColumn = selectionMode ? "col-start-4" : "col-start-3";
  const wideUpdatedByColumn = selectionMode ? "col-start-5" : "col-start-4";
  const wideActionsColumn = selectionMode ? "col-start-6" : "col-start-5";
  const detailsFromTitle = Boolean(
    onViewDetails && (item.type === "song" || standaloneLibrary || compactLayout),
  );
  const addActionLabel = justAdded
    ? `Added to outline: ${item.name}`
    : `Add to outline: ${item.name}`;

  return (
    <div
      role="listitem"
      data-item-id={item._id}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden border-b border-gray-700 transition-colors hover:bg-cyan-500/10",
        index % 2 === 0 ? "bg-white/[0.035]" : "bg-white/[0.065]",
      )}
      data-stack-compact-actions={stackCompactActions}
    >
      <div
        className={cn(
          "grid items-center gap-1 py-2 pl-2 pr-1 sm:pl-4 sm:pr-4",
          libraryColumns && !compactLayout && "gap-2 py-0.5",
          libraryColumns && compactLayout && FILTERED_COMPACT_LIBRARY_ROW_PADDING,
          rowColumns,
        )}
      >
        {selectionMode ? (
          <Checkbox
            label={compactLayout ? `Select ${item.name}` : undefined}
            hideLabel
            checked={selected}
            onCheckedChange={(checked) => onSelectionChange?.(checked)}
            aria-label={`Select ${item.name}`}
            className={cn(
              "col-start-1 row-start-1 flex items-center justify-center",
              compactLayout ? "size-[44px]" : "size-8",
            )}
            disabled={selectionDisabled}
          />
        ) : null}
        {!compactLayout ? (
          <span
            className={cn(
              iconColumn,
              "row-start-1 flex min-w-0 items-center justify-center",
            )}
            role="img"
            aria-label={itemTypeLabel}
            title={itemTypeLabel}
          >
            {ItemTypeIcon ? (
              <ItemTypeIcon
                size={18}
                color={iconColorMap.get(item.type)}
                aria-hidden="true"
              />
            ) : null}
          </span>
        ) : null}
        <div
          className={cn(
            compactLayout
              ? stackCompactActions
                ? selectionMode ? "col-start-2 row-start-1" : "col-start-1 row-start-1"
                : selectionMode ? "col-start-2 row-start-1" : "col-start-1 row-start-1"
              : nameColumn,
            "row-start-1 flex min-w-0 items-center gap-2",
          )}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-0" title={item.name}>
            {detailsFromTitle ? (
              <button
                type="button"
                className={cn(
                  "group min-w-0 w-full cursor-pointer rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-cyan-400",
                  compactLayout ? "min-h-[44px]" : "min-h-0",
                )}
                data-testid="item-library-title"
                aria-label={viewDetailsAriaLabel}
                onClick={onViewDetails}
              >
                <HighlightWords
                  searchValue={searchValue}
                  string={item.name.trimStart()}
                  className={cn(
                    "block text-base font-medium group-hover:text-cyan-200 group-focus-visible:underline",
                    compactLayout ? "whitespace-normal break-words" : "truncate",
                  )}
                  highlightWordColor={showWords ? "text-white" : "text-orange-400"}
                  nonHighlightWordColor={searchValue ? "text-gray-300" : "text-white"}
                  allowPartial
                  inline
                />
                {item.type === "song" && artistName && !compactLayout ? (
                  <span className="block truncate text-sm text-gray-400" title={artistName}>
                    {artistName}
                  </span>
                ) : null}
                {compactLayout && compactMetadata ? (
                  <span
                    className="block whitespace-normal break-words text-sm leading-5 text-gray-400"
                    data-testid="item-library-secondary-metadata"
                    title={artistName || compactMetadata}
                  >
                    {compactMetadata}
                  </span>
                ) : null}
              </button>
            ) : (
              <HighlightWords
                searchValue={searchValue}
                string={item.name.trimStart()}
                className={cn(
                  "text-base",
                  compactLayout ? "whitespace-normal break-words" : "truncate",
                )}
                highlightWordColor={showWords ? "text-white" : "text-orange-400"}
                nonHighlightWordColor={searchValue ? "text-gray-300" : "text-white"}
                allowPartial
              />
            )}
            {item.type === "song" && artistName && !detailsFromTitle && !compactLayout ? (
              <p className="truncate text-sm text-gray-400" title={artistName}>
                {artistName}
              </p>
            ) : null}
          </div>
        </div>
        {libraryColumns && auditDisplay && !compactLayout ? (
          <>
            <div
              className={cn(wideUpdatedColumn, "row-start-1 min-w-0 text-xs leading-5 text-gray-400")}
              title={`Updated: ${auditDisplay.updatedAt}`}
            >
              <span className="block truncate">{auditDisplay.updatedAt}</span>
            </div>
            <div
              className={cn(wideUpdatedByColumn, "row-start-1 min-w-0 text-xs leading-5 text-gray-400")}
              title={`Updated by: ${auditDisplay.updatedBy}`}
            >
              <span className="block truncate">{auditDisplay.updatedBy}</span>
            </div>
          </>
        ) : null}
        <div
          className={cn(
            "flex min-w-0 items-center justify-end gap-1",
            compactLayout && stackCompactActions
              ? cn(selectionMode ? "col-span-2 col-start-1" : "col-start-1", "row-start-2")
              : compactLayout
                ? cn(selectionMode ? "col-start-3" : "col-start-2", "row-start-1")
                  : libraryColumns
                    ? cn(wideActionsColumn, "row-start-1")
                    : "row-start-1 col-start-3",
          )}
        >
          {matchedWords && !libraryColumns ? (
            <Button
              type="button"
              onClick={updateWords}
              svg={WholeWord}
              color="#fb923c"
              variant="tertiary"
              iconSize="sm"
              aria-label={`${showWords ? "Hide" : "Show"} matching lyrics for ${item.name}`}
            />
          ) : null}
          {onViewDetails && !detailsFromTitle ? (
            <Button
              type="button"
              onClick={onViewDetails}
              svg={Info}
              variant="tertiary"
              color="#22d3ee"
              iconSize="sm"
              className="size-8 min-h-[32px] min-w-8 justify-center p-0"
              aria-label={viewDetailsAriaLabel}
            />
          ) : null}
          {canAdd ? (
            <Button
              variant="primary"
              color={justAdded ? "#84cc16" : "#22d3ee"}
              className={cn(
                "text-sm leading-4",
                compactAddAction && compactLayout
                  ? "size-[44px] min-h-[44px] min-w-[44px] justify-center p-0"
                  : "min-h-[32px] px-2 py-0.5",
              )}
              padding={compactAddAction && compactLayout ? "p-0" : "py-0.5 px-2"}
              disabled={justAdded}
              svg={justAdded ? Check : Plus}
              iconSize="sm"
              aria-label={compactAddAction && compactLayout ? addActionLabel : undefined}
              title={compactAddAction && compactLayout ? addActionLabel : undefined}
              onClick={() => addItem(item)}
            >
              {compactAddAction && compactLayout
                ? null
                : justAdded ? "Added." : addButtonLabel}
            </Button>
          ) : null}
          {hasOverflowActions ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="tertiary"
                  svg={EllipsisVertical}
                  iconSize="sm"
                  className={cn(
                    "shrink-0 justify-center p-0",
                    compactLayout ? "size-[44px] min-h-[44px] min-w-[44px]" : "size-8 min-h-[32px] min-w-8",
                  )}
                  aria-label={`Actions for ${item.name}`}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onViewDetails && item.type === "song" ? (
                  <DropdownMenuItem onSelect={onViewDetails}>
                    <Info />View details
                  </DropdownMenuItem>
                ) : null}
                {onEdit ? (
                  <DropdownMenuItem onSelect={onEdit}>
                    <Pencil />Edit song
                  </DropdownMenuItem>
                ) : null}
                {onAddToServicePlan ? (
                  <DropdownMenuItem onSelect={onAddToServicePlan}>
                    <CalendarPlus />Add to service plan
                  </DropdownMenuItem>
                ) : null}
                {matchedWords && libraryColumns ? (
                  <DropdownMenuItem onSelect={updateWords}>
                    <WholeWord />{showWords ? "Hide lyrics" : "Show lyrics"}
                  </DropdownMenuItem>
                ) : null}
                {canDelete ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => setItemToBeDeleted(item)}
                  >
                    <Trash2 />Delete
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
      {showWordsSection ? (
        <HighlightWords
          searchValue={searchValue}
          string={matchedWords}
          className="max-h-32 overflow-y-auto border-t-2 border-white/10 px-4 py-2 text-sm text-gray-300"
        />
      ) : null}
    </div>
  );
};

export default FilteredItem;
