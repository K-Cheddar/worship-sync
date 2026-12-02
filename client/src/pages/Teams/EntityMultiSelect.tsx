import { useMemo, useState, type ReactNode } from "react";
import { Check } from "lucide-react";

import { cn } from "@/utils/cnHelper";
import Button from "../../components/Button/Button";
import SearchInput from "../../components/Input/SearchInput";
import SelectAllButton from "../../components/SelectAllButton";
import PositionIconBadge from "../../components/icons/PositionIconBadge";
import type { PositionIcon } from "../../components/icons/iconTypes";
import {
  boardFieldsetDescriptionClassName,
  boardFieldsetLegendClassName,
  boardIntakeFieldsetClassName,
} from "./teamsStyles";

export type EntityMultiSelectOption = {
  id: string;
  label: string;
  sublabel?: string;
  icon?: PositionIcon;
  archived?: boolean;
  /** Matches an entry in `groups` so the option can be filtered by it (e.g. its team). */
  groupId?: string;
};

/** A filter chip scoping the list to one slice of the options (e.g. one team). */
export type EntityMultiSelectGroup = {
  id: string;
  label: string;
};

type EntityMultiSelectProps = {
  label: string;
  /** Hide the field legend when the parent already provides the section heading. */
  hideLabel?: boolean;
  /** Hide the built-in Select all control when the parent places it elsewhere. */
  hideSelectAll?: boolean;
  description?: string;
  options: EntityMultiSelectOption[];
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  /** Show the search box once there are at least this many options. */
  searchThreshold?: number;
  showSearch?: boolean;
  emptyText?: string;
  variant?: "admin" | "board-attendee";
  /** When set, sublabel renders above label with stronger visual weight (e.g. service dates). */
  emphasizeSublabel?: boolean;
  /** Keep the label and sublabel on one line for compact option lists. */
  inlineSublabel?: boolean;
  /** Trailing control per option (e.g. cross-section Edit link). Rendered outside the toggle. */
  renderOptionAction?: (option: EntityMultiSelectOption) => ReactNode;
  /** Filter chips shown above the list; each scopes it to options with that `groupId`. */
  groups?: EntityMultiSelectGroup[];
  /** Hide the filter chips while retaining the configured group scope. */
  hideGroupFilters?: boolean;
  /** Accessible name for the chip row, e.g. "Filter positions by team". */
  groupFilterLabel?: string;
  /** Chip label that clears the group filter. */
  allGroupsLabel?: string;
  /** Group IDs used by the initial, reactive filter scope. Empty means all groups. */
  defaultGroupIds?: string[];
};

type GroupScope =
  | { type: "default" }
  | { type: "all" }
  | { type: "groups"; groupIds: string[] };

const DEFAULT_GROUP_SCOPE: GroupScope = { type: "default" };

/**
 * Vertical, large-hit-area multi-select list. Each option is a full-width
 * toggle row showing a cyan check when selected. Replaces cramped checkbox
 * grids for picking members/positions onto a team.
 */
const EntityMultiSelect = ({
  label,
  hideLabel = false,
  hideSelectAll = false,
  description,
  options,
  value,
  onChange,
  disabled = false,
  searchThreshold = 6,
  showSearch = true,
  emptyText = "Nothing to choose yet.",
  variant = "admin",
  emphasizeSublabel = false,
  inlineSublabel = false,
  renderOptionAction,
  groups,
  hideGroupFilters = false,
  groupFilterLabel,
  allGroupsLabel = "All",
  defaultGroupIds = [],
}: EntityMultiSelectProps) => {
  const [query, setQuery] = useState("");
  const [groupScope, setGroupScope] = useState<GroupScope>(DEFAULT_GROUP_SCOPE);
  const isBoard = variant === "board-attendee";

  const groupChips = groups && groups.length > 1 ? groups : undefined;
  const validGroupIds = useMemo(
    () => new Set(groupChips?.map((group) => group.id) || []),
    [groupChips],
  );
  const validDefaultGroupIds = useMemo(
    () => defaultGroupIds.filter((id) => validGroupIds.has(id)),
    [defaultGroupIds, validGroupIds],
  );
  // Stale explicit IDs are ignored; when none remain, resume the reactive default.
  const activeScope =
    groupScope.type === "groups"
      ? (() => {
          const groupIds = groupScope.groupIds.filter((id) => validGroupIds.has(id));
          if (groupIds.length || groupScope.groupIds.length === 0) {
            return { type: "groups" as const, groupIds };
          }
          return DEFAULT_GROUP_SCOPE;
        })()
      : groupScope;
  const hasDefaultGroups = validDefaultGroupIds.length > 0;
  const scopeChips = groupChips
    ? [
        { key: "all", label: allGroupsLabel, scope: { type: "all" as const } },
        ...groupChips.map((group) => ({
          key: `group-${group.id}`,
          label: group.label,
          scope: { type: "group" as const, groupId: group.id },
        })),
      ]
    : undefined;

  // Everything the group filter allows; search narrows this further for display,
  // while Select all / Clear all stays scoped to the visible group.
  const scopedOptions = useMemo(
    () => {
      if (activeScope.type === "all") return options;
      const groupIds =
        activeScope.type === "groups"
          ? activeScope.groupIds
          : validDefaultGroupIds;
      if (!groupIds.length) return options;
      const allowedGroupIds = new Set(groupIds);
      return options.filter(
        (option) => option.groupId && allowedGroupIds.has(option.groupId),
      );
    },
    [activeScope, options, validDefaultGroupIds],
  );

  const selectableIds = useMemo(
    () => scopedOptions.filter((option) => !option.archived || value.includes(option.id)).map((o) => o.id),
    [scopedOptions, value],
  );

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return scopedOptions;
    return scopedOptions.filter((option) =>
      option.label.toLowerCase().includes(trimmed),
    );
  }, [scopedOptions, query]);

  const toggle = (id: string) => {
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  };

  const allSelected =
    selectableIds.length > 0 && selectableIds.every((id) => value.includes(id));

  // Selections outside the active group are left untouched by Select all / Clear all.
  const toggleSelectAll = () => {
    if (allSelected) {
      const scoped = new Set(selectableIds);
      onChange(value.filter((id) => !scoped.has(id)));
      return;
    }
    onChange([...value, ...selectableIds.filter((id) => !value.includes(id))]);
  };

  return (
    // The legend sits inside the header row (so Select all can sit beside it),
    // which means it is not the fieldset's caption and contributes no
    // accessible name. Name the group explicitly so screen readers and tests
    // can tell one list from another.
    <fieldset
      disabled={disabled}
      className={cn("min-w-0", isBoard && boardIntakeFieldsetClassName)}
      aria-label={label}
    >
      {hideLabel ? (
        !hideSelectAll && selectableIds.length > 0 ? (
          <div className="flex justify-end">
            <SelectAllButton
              allSelected={allSelected}
              tone={isBoard ? "board-attendee" : "admin"}
              onClick={toggleSelectAll}
            />
          </div>
        ) : null
      ) : (
        <div className="flex items-center justify-between gap-2">
          <legend
            className={cn(
              isBoard ? boardFieldsetLegendClassName : "p-1 text-sm font-semibold",
            )}
          >
            {label}
            {value.length ? (
              <span
                className={cn(
                  "ml-1 text-xs font-normal",
                  isBoard ? "text-amber-300/80" : "text-cyan-300",
                )}
              >
                ({value.length} selected)
              </span>
            ) : null}
          </legend>
          {!hideSelectAll && selectableIds.length > 0 ? (
            <SelectAllButton
              allSelected={allSelected}
              tone={isBoard ? "board-attendee" : "admin"}
              onClick={toggleSelectAll}
            />
          ) : null}
        </div>
      )}
      {description ? (
        <p
          className={cn(
            "mb-2",
            isBoard ? boardFieldsetDescriptionClassName : "px-1 text-xs text-gray-400",
          )}
        >
          {description}
        </p>
      ) : null}
      {groupChips && !hideGroupFilters ? (
        <div
          className="mb-2 flex flex-wrap gap-1.5"
          role="group"
          aria-label={groupFilterLabel || `Filter ${label.toLowerCase()}`}
        >
          {scopeChips?.map((chip) => {
            let selected = false;
            if (chip.scope.type === "all") {
              selected =
                activeScope.type === "all" ||
                (activeScope.type === "default" && !hasDefaultGroups) ||
                (activeScope.type === "groups" && activeScope.groupIds.length === 0);
            } else if (chip.scope.type === "group") {
              selected =
                activeScope.type === "groups"
                  ? activeScope.groupIds.includes(chip.scope.groupId)
                  : activeScope.type === "default" &&
                    validDefaultGroupIds.includes(chip.scope.groupId);
            }
            return (
              <Button
                key={chip.key}
                type="button"
                variant="tertiary"
                isSelected={selected}
                aria-pressed={selected}
                truncate
                padding="px-2 py-1"
                className={cn(
                  "text-xs max-md:min-h-11",
                  selected &&
                  (isBoard
                    ? "border border-amber-400/50 bg-amber-400/10 text-amber-100"
                    : "border border-cyan-500/50 bg-cyan-950/40 text-cyan-100"),
                )}
                onClick={() => {
                  if (chip.scope.type === "all") {
                    setGroupScope({ type: "all" });
                  } else if (chip.scope.type === "group") {
                    const { groupId } = chip.scope;
                    const currentGroupIds =
                      activeScope.type === "groups"
                        ? activeScope.groupIds
                        : activeScope.type === "default"
                          ? validDefaultGroupIds
                          : [];
                    const nextGroupIds = currentGroupIds.includes(groupId)
                      ? currentGroupIds.filter((id) => id !== groupId)
                      : [...currentGroupIds, groupId];
                    setGroupScope({ type: "groups", groupIds: nextGroupIds });
                  }
                }}
              >
                {chip.label}
              </Button>
            );
          })}
        </div>
      ) : null}
      {showSearch && options.length >= searchThreshold ? (
        <SearchInput
          className="mb-2"
          label={`Search ${label}`}
          hideLabel
          placeholder={`Search ${label.toLowerCase()}…`}
          value={query}
          labelClassName={isBoard ? "text-stone-200" : undefined}
          inputClassName={
            isBoard
              ? "rounded-md border border-stone-600 bg-stone-900 text-stone-100 placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
              : undefined
          }
          onChange={(next) => setQuery(String(next))}
        />
      ) : null}
      <div
        className={cn(
          isBoard ? "space-y-1" : "max-h-64 space-y-1 overflow-y-auto rounded-md border border-gray-700 bg-gray-950/60 p-2",
        )}
      >
        {options.length === 0 ? (
          <p className={cn("text-sm", isBoard ? "text-stone-400" : "text-gray-400")}>
            {emptyText}
          </p>
        ) : filtered.length === 0 ? (
          <p className={cn("text-sm", isBoard ? "text-stone-400" : "text-gray-400")}>
            No matches.
          </p>
        ) : (
          filtered.map((option) => {
            const checked = value.includes(option.id);
            const disabled = Boolean(option.archived) && !checked;
            const optionAction = renderOptionAction?.(option);
            return (
              <div
                key={option.id}
                className={cn(
                  "flex items-stretch gap-1 rounded-md",
                  checked
                    ? isBoard
                      ? "bg-amber-400/10 text-stone-50 ring-1 ring-amber-400/20"
                      : "border border-cyan-400/60 bg-cyan-400/10 text-cyan-50"
                    : isBoard
                      ? "text-stone-100"
                      : "border border-gray-700 bg-gray-950/40 text-gray-100",
                  disabled && "opacity-50",
                )}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  disabled={disabled}
                  onClick={() => toggle(option.id)}
                  className={cn(
                    "flex min-w-0 flex-1 items-start gap-3 px-2.5 py-2 text-left text-sm transition-colors",
                    inlineSublabel && "items-center",
                    !disabled &&
                    (isBoard
                      ? "cursor-pointer hover:bg-stone-800/40"
                      : "cursor-pointer hover:bg-gray-800/60"),
                    disabled && "cursor-not-allowed",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border",
                      inlineSublabel && "mt-0",
                      checked
                        ? isBoard
                          ? "border-amber-400 bg-amber-400 text-stone-950"
                          : "border-cyan-400 bg-cyan-400 text-gray-950"
                        : isBoard
                          ? "border-stone-600"
                          : "border-gray-600",
                    )}
                  >
                    {checked ? <Check className="h-3.5 w-3.5 stroke-[3]" /> : null}
                  </span>
                  {option.icon ? (
                    <PositionIconBadge
                      icon={option.icon}
                      className={cn("h-7 w-7", isBoard && "border-stone-600")}
                    />
                  ) : null}
                  <span
                    className={cn(
                      "min-w-0 flex-1",
                      inlineSublabel && !emphasizeSublabel && "flex items-baseline gap-2",
                    )}
                  >
                    {option.sublabel && emphasizeSublabel ? (
                      <>
                        <span
                          className={cn(
                            "block truncate text-base font-semibold leading-snug",
                            isBoard ? "text-stone-50" : "text-white",
                          )}
                        >
                          {option.sublabel}
                        </span>
                        <span
                          className={cn(
                            "mt-0.5 block truncate text-sm font-medium leading-snug",
                            isBoard ? "text-stone-300" : "text-gray-300",
                          )}
                        >
                          {option.label}
                          {option.archived ? " (archived)" : ""}
                        </span>
                      </>
                    ) : (
                      <>
                        <span
                          className="block min-w-0 truncate font-medium"
                          title={inlineSublabel ? option.label : undefined}
                        >
                          {option.label}
                          {option.archived ? " (archived)" : ""}
                        </span>
                        {option.sublabel ? (
                          <span
                            className={cn(
                              "block truncate text-xs",
                              inlineSublabel && "max-w-[40%] shrink-[2]",
                              isBoard ? "text-stone-400" : "text-gray-400",
                            )}
                            title={inlineSublabel ? option.sublabel : undefined}
                          >
                            {option.sublabel}
                          </span>
                        ) : null}
                      </>
                    )}
                  </span>
                </button>
                {optionAction ? (
                  <div className="flex shrink-0 items-center pr-2">{optionAction}</div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </fieldset>
  );
};

export default EntityMultiSelect;
