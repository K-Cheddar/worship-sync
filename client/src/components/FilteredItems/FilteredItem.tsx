import { useState } from "react";
import {
  Check,
  CalendarPlus,
  EllipsisVertical,
  Eye,
  LayoutList,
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
import { alternatingAdminListRowBg } from "../../utils/listRowStripes";
import { cn } from "../../utils/cnHelper";
import {
  getItemTypeLabel,
  iconColorMap,
  svgMap,
} from "../../utils/itemTypeMaps";
import type { filteredItemsListType } from "./FilteredItems";
import HighlightWords from "./HighlightWords";
import Checkbox from "../Checkbox/Checkbox";
import type { ItemLibraryAuditDisplay } from "../../utils/itemLibraryPresentation";

export const FILTERED_ITEM_GRID_COLUMNS =
  "grid gap-1 grid-cols-[20px_minmax(0,1fr)_9rem] md:gap-2 md:grid-cols-[20px_minmax(0,1fr)_15rem]";
export const FILTERED_DETAILS_GRID_COLUMNS =
  "grid gap-1 grid-cols-[20px_minmax(0,1fr)_9rem] md:gap-2 md:grid-cols-[20px_minmax(0,1fr)_21rem]";
export const FILTERED_LIBRARY_GRID_COLUMNS =
  "grid gap-2 grid-cols-[24px_minmax(16rem,3fr)_minmax(7rem,1fr)_minmax(8rem,1fr)_auto]";
export const FILTERED_LIBRARY_SELECTION_GRID_COLUMNS =
  "grid gap-2 grid-cols-[24px_24px_minmax(16rem,3fr)_minmax(7rem,1fr)_minmax(8rem,1fr)_auto]";
export const FILTERED_COMPACT_LIBRARY_GRID_COLUMNS =
  "grid grid-cols-[24px_minmax(0,1fr)_auto_44px] gap-1";
export const FILTERED_COMPACT_LIBRARY_SELECTION_GRID_COLUMNS =
  "grid grid-cols-[44px_24px_minmax(0,1fr)_auto_44px] gap-1";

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
  onSelectionChange?: (selected: boolean) => void;
  libraryColumns?: boolean;
  auditDisplay?: ItemLibraryAuditDisplay;
  compactLayout?: boolean;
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
  onSelectionChange,
  libraryColumns = false,
  auditDisplay,
  compactLayout = false,
  standaloneLibrary = false,
}: FilteredItemProps) => {
  const [justAdded, setJustAdded] = useState(false);
  const canAdd = showAddButton ?? canMutateLibrary;
  const canDelete = showDelete ?? canMutateLibrary;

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
    setTimeout(() => setJustAdded(false), 2000);
  };

  const matchedWords = item.matchedWords;
  const showWordsSection = showWords && matchedWords;
  const ItemTypeIcon = svgMap.get(item.type);
  const itemTypeLabel = getItemTypeLabel(item.type);
  const hasOverflowActions = Boolean(
    onViewDetails || onEdit || onAddToServicePlan || canDelete || (matchedWords && libraryColumns),
  );
  let rowColumns = FILTERED_ITEM_GRID_COLUMNS;
  if (useDetailsGrid) rowColumns = FILTERED_DETAILS_GRID_COLUMNS;
  if (libraryColumns) {
    if (compactLayout) {
      rowColumns = selectionMode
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
      ? "grid grid-cols-[44px_20px_minmax(0,1fr)_auto] gap-1"
      : "grid grid-cols-[20px_minmax(0,1fr)_auto] gap-1";
  }

  const iconColumn = selectionMode ? "col-start-2" : "col-start-1";
  const nameColumn = selectionMode ? "col-start-3" : "col-start-2";
  const compactActionsColumn = selectionMode ? "col-start-4" : "col-start-3";
  const wideUpdatedColumn = selectionMode ? "col-start-4" : "col-start-3";
  const wideUpdatedByColumn = selectionMode ? "col-start-5" : "col-start-4";
  const wideActionsColumn = selectionMode ? "col-start-6" : "col-start-5";

  return (
    <div
      role="listitem"
      data-item-id={item._id}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden border-b border-gray-700 transition-colors hover:bg-cyan-500/10",
        alternatingAdminListRowBg(index),
      )}
    >
      <div
        className={cn(
          "grid items-center gap-1 py-2 pl-2 pr-1 sm:pl-4 sm:pr-4",
          libraryColumns && !compactLayout && "gap-2 py-1",
          rowColumns,
        )}
      >
        {selectionMode ? (
          <Checkbox
            checked={selected}
            onCheckedChange={(checked) => onSelectionChange?.(checked)}
            aria-label={`Select ${item.name}`}
            className="col-start-1 row-start-1 flex size-11 items-center justify-center"
          />
        ) : null}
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
        <div
          className={cn(
            nameColumn,
            "row-start-1 flex min-w-0 items-center gap-2",
          )}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-0" title={item.name}>
            {standaloneLibrary && onViewDetails ? (
              <button
                type="button"
                className="min-h-11 min-w-0 w-full cursor-pointer rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                aria-label={viewDetailsAriaLabel}
                onClick={onViewDetails}
              >
                <HighlightWords
                  searchValue={searchValue}
                  string={item.name.trimStart()}
                  className={cn(
                    "block text-base font-medium",
                    compactLayout ? "whitespace-normal break-words" : "truncate",
                  )}
                  highlightWordColor={showWords ? "text-white" : "text-orange-400"}
                  nonHighlightWordColor={searchValue ? "text-gray-300" : "text-white"}
                  allowPartial
                  inline
                />
                {item.type === "song" && artistName ? (
                  <span className="block truncate text-sm text-gray-400" title={artistName}>
                    {artistName}
                  </span>
                ) : null}
                {compactLayout && (songKey || arrangementCount) ? (
                  <span className="block text-xs leading-5 text-gray-500">
                    {[
                      songKey ? `Key ${songKey}` : "",
                      arrangementCount ? `${arrangementCount} ${arrangementCount === 1 ? "arrangement" : "arrangements"}` : "",
                    ].filter(Boolean).join(" · ")}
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
            {item.type === "song" && artistName && !(standaloneLibrary && onViewDetails) ? (
              <p className="truncate text-sm text-gray-400" title={artistName}>
                {artistName}
              </p>
            ) : null}
            {compactLayout && libraryColumns && auditDisplay && !standaloneLibrary ? (
              <p className="text-xs leading-5 text-gray-400">
                Updated {auditDisplay.updatedAt} <span aria-hidden="true">·</span> {auditDisplay.updatedBy}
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
            compactLayout && libraryColumns
              ? cn(compactActionsColumn, "col-span-2 row-start-1")
              : compactLayout
                ? cn(selectionMode ? "col-start-4" : "col-start-3", "row-start-1")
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
              aria-label={`${showWords ? "Hide" : "Show"} matching lyrics for ${item.name}`}
            />
          ) : null}
          {onViewDetails && !standaloneLibrary ? (
            <Button
              type="button"
              onClick={onViewDetails}
              svg={LayoutList}
              variant="tertiary"
              color="#22d3ee"
              className="min-h-11"
              aria-label={viewDetailsAriaLabel}
            >
              <span className="sr-only sm:not-sr-only">View details</span>
            </Button>
          ) : null}
          {canAdd ? (
            <Button
              variant="primary"
              color={justAdded ? "#84cc16" : "#22d3ee"}
              className={cn("min-h-10 text-sm leading-4", compactLayout && "min-h-11 px-2")}
              padding="py-1 px-2"
              disabled={justAdded}
              svg={justAdded ? Check : Plus}
              onClick={() => addItem(item)}
            >
              {justAdded ? "Added." : addButtonLabel}
            </Button>
          ) : null}
          {hasOverflowActions ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="tertiary"
                  svg={EllipsisVertical}
                  className="size-11 min-h-11 min-w-11 shrink-0 justify-center p-0"
                  aria-label={`Actions for ${item.name}`}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onViewDetails ? (
                  <DropdownMenuItem onSelect={onViewDetails}>
                    <Eye />View details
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
