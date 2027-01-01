import { useMemo, useState } from "react";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import type { KeyboardEvent } from "react";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, Grip, Plus, X } from "lucide-react";
import Button from "../../components/Button/Button";
import Modal from "../../components/Modal/Modal";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerSmClassName,
} from "../../components/ui/tabs";
import { useSensors } from "../../utils/dndUtils";
import { cn } from "../../utils/cnHelper";
import {
  getPrimaryNavigationDestinations,
  type PrimaryNavigationAccess,
} from "../../utils/primaryNavigation";
import type { PlatformCapabilities } from "../../utils/platformCapabilities";
import {
  HOME_SHORTCUT_MAX_LIMIT,
  PRIMARY_NAVIGATION_MAX_CUSTOM_LIMIT,
  type HomeShortcutCatalogEntry,
  type HomeShortcutGroup,
  getHomeShortcutTitle,
} from "./homeShortcutCatalog";
import { moveHomeShortcut } from "./homeShortcutPreferences";
import { HomeNavigationIcon } from "./HomeNavigation";
import {
  getPrimaryNavigationItemToneClassName,
  PRIMARY_NAVIGATION_ITEM_CLASS,
  PrimaryNavigationItemContent,
} from "../../components/PrimaryNavigation/PrimaryNavigationItem";

const GROUPS: Array<{ id: HomeShortcutGroup; label: string }> = [
  { id: "service-preparation", label: "Service preparation" },
  { id: "presentation", label: "Presentation" },
  { id: "teams", label: "Teams and church" },
  { id: "administration", label: "Administration" },
  { id: "music", label: "Songs and music" },
  { id: "primary", label: "Primary navigation" },
];

const DestinationTitle = ({
  title,
  mobileLabel,
  description,
}: {
  title: string;
  mobileLabel?: string;
  description?: string;
}) => (
  <span className="min-w-0 flex-1 leading-tight">
    <span className="block break-words text-sm font-medium text-white">{title}</span>
    {description ? (
      <span className="mt-0.5 block break-words text-xs font-normal text-gray-400">
        {description}
      </span>
    ) : null}
    {mobileLabel && mobileLabel !== title ? (
      <span className="mt-0.5 block break-words text-xs font-normal text-gray-400">
        Shown as “{mobileLabel}”
      </span>
    ) : null}
  </span>
);

const SortableShortcutRow = ({
  entry,
  mobileLabel,
  onRemove,
  onKeyboardMove,
}: {
  entry: HomeShortcutCatalogEntry;
  mobileLabel?: string;
  onRemove: () => void;
  onKeyboardMove: (direction: -1 | 1) => void;
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
  } = useSortable({ id: entry.id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const handleKeyboardMove = (event: KeyboardEvent<HTMLButtonElement>) => {
    listeners?.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      onKeyboardMove(event.key === "ArrowUp" ? -1 : 1);
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className="flex min-h-12 items-center gap-2 rounded-lg border border-gray-700 bg-gray-900/70 px-2"
    >
      <Button
        ref={setActivatorNodeRef}
        type="button"
        variant="tertiary"
        padding="px-2 py-1"
        svg={Grip}
        aria-label={`Reorder ${entry.title}`}
        className="shrink-0 touch-none"
        title="Use the arrow keys to reorder"
        {...attributes}
        {...listeners}
        onKeyDown={handleKeyboardMove}
      />
      <HomeNavigationIcon icon={entry.icon} iconColorClass={entry.iconColorClass} iconRef={entry.iconRef} size="sm" />
      <DestinationTitle title={getHomeShortcutTitle(entry)} mobileLabel={mobileLabel} />
      <Button
        type="button"
        variant="tertiary"
        padding="px-2 py-1"
        svg={X}
        aria-label={`Remove ${entry.title}`}
        onClick={onRemove}
        className="shrink-0"
      />
    </li>
  );
};

const HomeShortcutCustomizationDialog = ({
  isOpen,
  catalog,
  navigationCatalog,
  selectedIds,
  navigationSelectedIds,
  navigationAccess,
  navigationCapabilities,
  recommendedIds,
  recommendedNavigationIds,
  hiddenCount = 0,
  navigationHiddenCount = 0,
  onClose,
  onSave,
}: {
  isOpen: boolean;
  catalog: HomeShortcutCatalogEntry[];
  navigationCatalog: HomeShortcutCatalogEntry[];
  selectedIds: string[];
  navigationSelectedIds: string[];
  navigationAccess: PrimaryNavigationAccess;
  navigationCapabilities: PlatformCapabilities;
  recommendedIds: string[];
  recommendedNavigationIds: string[];
  hiddenCount?: number;
  navigationHiddenCount?: number;
  onClose: () => void;
  onSave: (selectedIds: string[], navigationSelectedIds: string[], resetShortcuts: boolean, resetNavigation: boolean) => boolean;
}) => {
  const [draftIds, setDraftIds] = useState(selectedIds);
  const [draftNavigationIds, setDraftNavigationIds] = useState(navigationSelectedIds);
  const [activeSection, setActiveSection] = useState<"quick" | "navigation">("quick");
  const [resetShortcuts, setResetShortcuts] = useState(false);
  const [resetNavigation, setResetNavigation] = useState(false);
  const [saveError, setSaveError] = useState("");
  const sensors = useSensors({ includeKeyboard: true });
  const isQuick = activeSection === "quick";
  const currentIds = isQuick ? draftIds : draftNavigationIds;
  const currentCatalog = isQuick ? catalog : navigationCatalog;
  const currentCatalogById = useMemo(() => new Map(currentCatalog.map((entry) => [entry.id, entry])), [currentCatalog]);
  const allNavigationDestinations = getPrimaryNavigationDestinations(
    navigationAccess,
    navigationCapabilities,
    navigationCatalog,
    navigationCatalog.map((entry) => entry.id),
  );
  const navigationDestinationById = new Map(allNavigationDestinations.map((destination) => [destination.id, destination]));
  const previewDestinations = isQuick
    ? []
    : getPrimaryNavigationDestinations(
      navigationAccess,
      navigationCapabilities,
      navigationCatalog,
      draftNavigationIds,
    );
  const currentRecommendedIds = isQuick ? recommendedIds : recommendedNavigationIds;
  const currentHiddenCount = isQuick ? hiddenCount : navigationHiddenCount;
  const currentMax = isQuick ? HOME_SHORTCUT_MAX_LIMIT : PRIMARY_NAVIGATION_MAX_CUSTOM_LIMIT;
  const selectedEntries = currentIds
    .map((id) => currentCatalogById.get(id))
    .filter((entry): entry is HomeShortcutCatalogEntry => Boolean(entry));
  const visibleCatalog = currentCatalog.filter((entry) => isQuick ? entry.includeInQuickAccess : entry.includeInPrimaryNavigation);
  const effectiveHiddenCount = (isQuick ? resetShortcuts : resetNavigation) ? 0 : currentHiddenCount;
  const remainingSlots = Math.max(0, currentMax - currentIds.length - effectiveHiddenCount);

  const handleDragEnd = (event: DragEndEvent) => {
    if (!event.over || event.active.id === event.over.id) return;
    (isQuick ? setDraftIds : setDraftNavigationIds)((current) => moveHomeShortcut(current, String(event.active.id), String(event.over?.id)));
  };

  const toggleEntry = (entry: HomeShortcutCatalogEntry) => {
    setSaveError("");
    (isQuick ? setDraftIds : setDraftNavigationIds)((current) => current.includes(entry.id)
      ? current.filter((id) => id !== entry.id)
      : current.length + currentHiddenCount < currentMax
        ? [...current, entry.id]
        : current,
    );
  };

  const handleSave = () => {
    setSaveError("");
    if (onSave(draftIds, draftNavigationIds, resetShortcuts, resetNavigation)) onClose();
    else setSaveError("Could not save your Home preferences. Try again.");
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Customize Home"
      description="Choose Home shortcuts and mobile navigation destinations."
      size="md"
      contentPadding="p-0"
      contentClassName="flex flex-col"
      surfaceClassName="rounded-xl border border-gray-700 bg-gray-900"
    >
      <div className="space-y-5 overflow-y-auto px-4 pb-4">
        <Tabs value={activeSection} onValueChange={(value) => setActiveSection(value as "quick" | "navigation")}>
          <TabsList variant="line" size="sm" aria-label="Home preferences" className={lineTabsListShellClassName}>
            <TabsTrigger value="quick" className={lineTabsTriggerSmClassName}>Quick access</TabsTrigger>
            <TabsTrigger value="navigation" className={lineTabsTriggerSmClassName}>Mobile navigation</TabsTrigger>
          </TabsList>
        </Tabs>
        {!isQuick ? (
          <>
            <p className="-mt-3 text-xs text-gray-400">
              Choose which destinations appear in mobile navigation. Home and More stay fixed.
            </p>
            <section aria-labelledby="home-mobile-navigation-preview-heading" className="space-y-1.5">
              <h3 id="home-mobile-navigation-preview-heading" className="text-xs font-semibold text-gray-200">
                Mobile navigation preview
              </h3>
              <div
                aria-hidden="true"
                className="mx-auto grid h-16 w-full max-w-sm items-stretch border-t border-gray-700/80 bg-gray-950 px-1 pt-1"
                style={{ gridTemplateColumns: `repeat(${previewDestinations.length}, minmax(0, 1fr))` }}
              >
                {previewDestinations.map((destination) => {
                  const active = destination.id === "home";
                  return (
                    <div
                      key={destination.id}
                      className={cn(PRIMARY_NAVIGATION_ITEM_CLASS, getPrimaryNavigationItemToneClassName(active))}
                    >
                      <PrimaryNavigationItemContent destination={destination} active={active} />
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        ) : null}
        <section aria-labelledby="home-shortcuts-selected-heading">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 id="home-shortcuts-selected-heading" className="text-sm font-semibold text-white">{isQuick ? "Selected shortcuts" : "Selected destinations"}</h3>
            <span className="text-xs text-gray-400">{currentIds.length + effectiveHiddenCount} of {currentMax}</span>
          </div>
          {currentHiddenCount > 0 && !(isQuick ? resetShortcuts : resetNavigation) ? (
            <p className="mb-2 text-xs text-gray-400">
              {currentHiddenCount} saved {currentHiddenCount === 1 ? "destination is" : "destinations are"} unavailable right now and will stay saved.
            </p>
          ) : null}
          {selectedEntries.length ? (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={selectedEntries.map((entry) => entry.id)} strategy={verticalListSortingStrategy}>
                <ul className="space-y-2">
                  {selectedEntries.map((entry) => (
                    <SortableShortcutRow
                      key={entry.id}
                      entry={entry}
                      mobileLabel={isQuick ? undefined : navigationDestinationById.get(entry.id)?.label}
                      onRemove={() => toggleEntry(entry)}
                      onKeyboardMove={(direction) => (isQuick ? setDraftIds : setDraftNavigationIds)((current) => {
                        const index = current.indexOf(entry.id);
                        const targetId = current[index + direction];
                        return targetId ? moveHomeShortcut(current, entry.id, targetId) : current;
                      })}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          ) : effectiveHiddenCount === 0 ? (
            <p className="rounded-lg border border-dashed border-gray-700 px-3 py-3 text-sm text-gray-400">
              {isQuick ? "No shortcuts selected. Add tools below or save this empty selection." : "No destinations selected. Add tools below or save an empty navigation selection."}
            </p>
          ) : null}
        </section>

        <section aria-labelledby="home-shortcuts-available-heading">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 id="home-shortcuts-available-heading" className="text-sm font-semibold text-white">Available tools</h3>
          </div>
          <div className="space-y-4">
            {GROUPS.map((group) => {
              const entries = visibleCatalog.filter((entry) => entry.group === group.id);
              if (!entries.length) return null;
              return (
                <section key={group.id} aria-label={group.label}>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">{group.label}</h4>
                  <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800">
                    {entries.map((entry) => {
                      const isSelected = currentIds.includes(entry.id);
                      const canAdd = isSelected || remainingSlots > 0;
                      return (
                        <li key={entry.id} className="flex min-h-12 items-center gap-2 px-2">
                          <HomeNavigationIcon icon={entry.icon} iconColorClass={entry.iconColorClass} iconRef={entry.iconRef} size="sm" />
                          <DestinationTitle
                            title={getHomeShortcutTitle(entry)}
                            description={entry.description}
                            mobileLabel={isQuick ? undefined : navigationDestinationById.get(entry.id)?.label}
                          />
                          <Button
                            type="button"
                            variant="tertiary"
                            padding="px-2 py-1"
                            svg={isSelected ? X : Plus}
                            color={isSelected ? "#f87171" : "#4ade80"}
                            disabled={!canAdd}
                            aria-label={`${isSelected ? "Remove" : "Add"} ${entry.title}`}
                            onClick={() => toggleEntry(entry)}
                            className={cn("shrink-0", isSelected && "text-gray-300")}
                          >
                            {isSelected ? "Remove" : "Add"}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </section>
        {saveError ? <p role="alert" className="text-sm text-red-200">{saveError}</p> : null}
      </div>
      <footer className="flex flex-nowrap items-center gap-1 border-t border-gray-800 px-3 py-2">
        <Button
          type="button"
          variant="tertiary"
          padding="px-1.5 py-1"
          gap="gap-1"
          className="min-w-0 flex-1 justify-start text-xs sm:text-sm"
          onClick={() => {
            (isQuick ? setDraftIds : setDraftNavigationIds)(currentRecommendedIds.slice(0, currentMax));
            if (isQuick) setResetShortcuts(true);
            else setResetNavigation(true);
            setSaveError("");
          }}
        >
          <span className="block min-w-0 truncate">Restore defaults</span>
        </Button>
        <div className="ml-auto flex shrink-0 flex-nowrap gap-1">
          <Button
            type="button"
            variant="secondary"
            svg={X}
            iconSize="xs"
            padding="px-1.5 py-1"
            gap="gap-1"
            className="text-xs sm:text-sm"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            svg={Check}
            iconSize="xs"
            padding="px-1.5 py-1"
            gap="gap-1"
            className="text-xs sm:text-sm"
            onClick={handleSave}
          >
            Save
          </Button>
        </div>
      </footer>
    </Modal>
  );
};

export default HomeShortcutCustomizationDialog;
