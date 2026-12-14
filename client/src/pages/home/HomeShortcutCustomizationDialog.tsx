import { useMemo, useState } from "react";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import type { KeyboardEvent } from "react";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Grip, Plus, X } from "lucide-react";
import Button from "../../components/Button/Button";
import Modal from "../../components/Modal/Modal";
import { useSensors } from "../../utils/dndUtils";
import { cn } from "../../utils/cnHelper";
import {
  HOME_SHORTCUT_MAX_LIMIT,
  type HomeShortcutCatalogEntry,
  type HomeShortcutGroup,
  getHomeShortcutTitle,
} from "./homeShortcutCatalog";
import { moveHomeShortcut } from "./homeShortcutPreferences";
import { HomeNavigationIcon } from "./HomeNavigation";

const GROUPS: Array<{ id: HomeShortcutGroup; label: string }> = [
  { id: "service-preparation", label: "Service preparation" },
  { id: "presentation", label: "Presentation" },
  { id: "teams", label: "Teams and church" },
  { id: "administration", label: "Administration" },
  { id: "music", label: "Songs and music" },
  { id: "primary", label: "Primary navigation" },
];

const SortableShortcutRow = ({
  entry,
  onRemove,
  onKeyboardMove,
}: {
  entry: HomeShortcutCatalogEntry;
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
      <span className="min-w-0 flex-1 break-words text-sm font-medium text-white">
        {entry.title}
      </span>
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
  selectedIds,
  recommendedIds,
  hiddenCount = 0,
  onClose,
  onSave,
}: {
  isOpen: boolean;
  catalog: HomeShortcutCatalogEntry[];
  selectedIds: string[];
  recommendedIds: string[];
  hiddenCount?: number;
  onClose: () => void;
  onSave: (selectedIds: string[], resetUnavailable: boolean) => boolean;
}) => {
  const [draftIds, setDraftIds] = useState(selectedIds);
  const [resetUnavailable, setResetUnavailable] = useState(false);
  const [saveError, setSaveError] = useState("");
  const sensors = useSensors({ includeKeyboard: true });
  const catalogById = useMemo(() => new Map(catalog.map((entry) => [entry.id, entry])), [catalog]);
  const selectedEntries = draftIds
    .map((id) => catalogById.get(id))
    .filter((entry): entry is HomeShortcutCatalogEntry => Boolean(entry));
  const visibleCatalog = catalog.filter((entry) => entry.includeInQuickAccess);
  const effectiveHiddenCount = resetUnavailable ? 0 : hiddenCount;
  const remainingSlots = Math.max(0, HOME_SHORTCUT_MAX_LIMIT - draftIds.length - effectiveHiddenCount);

  const handleDragEnd = (event: DragEndEvent) => {
    if (!event.over || event.active.id === event.over.id) return;
    setDraftIds((current) => moveHomeShortcut(current, String(event.active.id), String(event.over?.id)));
  };

  const toggleEntry = (entry: HomeShortcutCatalogEntry) => {
    setSaveError("");
    setDraftIds((current) => current.includes(entry.id)
      ? current.filter((id) => id !== entry.id)
      : current.length + hiddenCount < HOME_SHORTCUT_MAX_LIMIT
        ? [...current, entry.id]
        : current,
    );
  };

  const handleSave = () => {
    setSaveError("");
    if (onSave(draftIds, resetUnavailable)) onClose();
    else setSaveError("Could not save your shortcuts. Try again.");
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Customize Quick access"
      description="Choose and reorder the shortcuts on your Home dashboard."
      size="md"
      contentPadding="p-0"
      contentClassName="flex flex-col"
      surfaceClassName="rounded-xl border border-gray-700 bg-gray-900"
    >
      <div className="space-y-5 overflow-y-auto px-4 pb-4">
        <section aria-labelledby="home-shortcuts-selected-heading">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 id="home-shortcuts-selected-heading" className="text-sm font-semibold text-white">Selected shortcuts</h3>
            <span className="text-xs text-gray-400">{draftIds.length + effectiveHiddenCount} of {HOME_SHORTCUT_MAX_LIMIT}</span>
          </div>
          {hiddenCount > 0 && !resetUnavailable ? (
            <p className="mb-2 text-xs text-gray-400">
              {hiddenCount} saved {hiddenCount === 1 ? "shortcut is" : "shortcuts are"} unavailable right now and will stay saved.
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
                      onRemove={() => toggleEntry(entry)}
                      onKeyboardMove={(direction) => setDraftIds((current) => {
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
              No shortcuts selected. Add tools below or save this empty selection.
            </p>
          ) : null}
        </section>

        <section aria-labelledby="home-shortcuts-available-heading">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 id="home-shortcuts-available-heading" className="text-sm font-semibold text-white">Available tools</h3>
            <span className="text-xs text-gray-400">{remainingSlots} {remainingSlots === 1 ? "spot" : "spots"} left</span>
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
                      const isSelected = draftIds.includes(entry.id);
                      const canAdd = isSelected || remainingSlots > 0;
                      return (
                        <li key={entry.id} className="flex min-h-12 items-center gap-2 px-2">
                          <HomeNavigationIcon icon={entry.icon} iconColorClass={entry.iconColorClass} iconRef={entry.iconRef} size="sm" />
                          <span className="min-w-0 flex-1 break-words py-2 text-sm text-gray-200">{getHomeShortcutTitle(entry)}</span>
                          <Button
                            type="button"
                            variant="tertiary"
                            padding="px-2 py-1"
                            svg={isSelected ? X : Plus}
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
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-800 px-4 py-3">
        <Button
          type="button"
          variant="tertiary"
          className="min-h-10"
          onClick={() => {
            setDraftIds(recommendedIds.slice(0, HOME_SHORTCUT_MAX_LIMIT));
            setResetUnavailable(true);
            setSaveError("");
          }}
        >
          Restore recommended defaults
        </Button>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" variant="primary" onClick={handleSave}>Save</Button>
        </div>
      </footer>
    </Modal>
  );
};

export default HomeShortcutCustomizationDialog;
