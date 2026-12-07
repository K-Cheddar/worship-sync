import { Plus } from "lucide-react";
import Button from "../../components/Button/Button";
import { SongOrder } from "../../types";
import Select from "../../components/Select/Select";
import { useCallback, useEffect, useRef, useState } from "react";
import generateRandomId from "../../utils/generateRandomId";
import { DndContext, DragEndEvent, useDroppable } from "@dnd-kit/core";
import { useSensors } from "../../utils/dndUtils";
import { arrayMove, SortableContext } from "@dnd-kit/sortable";
import SongSection from "./SongSection";
import { keepElementInView } from "../../utils/generalUtils";
import { itemSectionTextColorMap } from "../../utils/slideColorMap";
import { cn } from "../../utils/cnHelper";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "../../components/ui/Popover";

type SongSectionsProps = {
  songOrder: SongOrder[];
  setSongOrder: (songOrder: SongOrder[]) => void;
  currentSections: { value: string; label: string }[];
  selectedIndex: number;
  onSelectedIndexChange: (index: number) => void;
  linkedSectionName?: string | null;
  disabled?: boolean;
};

const SongSections = ({
  songOrder,
  setSongOrder,
  currentSections,
  selectedIndex,
  onSelectedIndexChange: setSelectedIndex,
  linkedSectionName,
  disabled = false,
}: SongSectionsProps) => {
  /** Remount Radix Select after each add so the same option can be chosen again. */
  const [addSectionSelectKey, setAddSectionSelectKey] = useState(0);
  const [repeatPopoverOpen, setRepeatPopoverOpen] = useState(false);
  const [lastAddedSectionName, setLastAddedSectionName] = useState<
    string | null
  >(null);

  const songOrderRef = useRef(songOrder);
  const selectedIndexRef = useRef(selectedIndex);
  songOrderRef.current = songOrder;
  selectedIndexRef.current = selectedIndex;

  const { setNodeRef } = useDroppable({
    id: "song-sections-list",
  });

  const sensors = useSensors();

  // TODO make this a Utility
  const onDragEnd = (event: DragEndEvent) => {
    const { over, active } = event;
    if (!over || !active) return;

    const { id } = over;
    const { id: activeId } = active;
    const newIndex = songOrder.findIndex((item) => item.id === id);
    const oldIndex = songOrder.findIndex((item) => item.id === activeId);
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
    const selectedId = songOrder[selectedIndex]?.id;
    const updatedOrder = arrayMove(songOrder, oldIndex, newIndex);
    setSongOrder(updatedOrder);
    const selectedAfterMove = updatedOrder.findIndex(({ id: entryId }) => entryId === selectedId);
    setSelectedIndex(selectedAfterMove >= 0 ? selectedAfterMove : 0);
  };

  const moveOccurrence = (from: number, to: number) => {
    if (disabled || to < 0 || to >= songOrder.length) return;
    setSongOrder(arrayMove(songOrder, from, to));
    setSelectedIndex(to);
  };

  const removeOccurrence = (index: number) => {
    if (disabled || index < 0 || index >= songOrder.length) return;
    const selectedId = songOrder[selectedIndex]?.id;
    const removedId = songOrder[index]?.id;
    const updatedOrder = songOrder.filter((_, currentIndex) => currentIndex !== index);
    setSongOrder(updatedOrder);
    const selectedAfterRemove = updatedOrder.findIndex(({ id }) => id === selectedId);
    setSelectedIndex(
      !updatedOrder.length ? 0 :
        selectedId && selectedId !== removedId && selectedAfterRemove >= 0
          ? selectedAfterRemove
          : Math.min(index, updatedOrder.length - 1),
    );
  };

  useEffect(() => {
    const itemElement = document.getElementById(
      `song-section-${selectedIndex}`
    );
    const parentElement = document.getElementById("song-sections-list");

    if (itemElement && parentElement) {
      keepElementInView({
        child: itemElement,
        parent: parentElement,
      });
    }
  }, [selectedIndex]);

  const appendSectionOfType = useCallback((sectionName: string) => {
    if (!sectionName) return;
    const updatedSongOrder = [...songOrderRef.current];
    const nextIndex = Math.max(selectedIndexRef.current + 1, 0);
    updatedSongOrder.splice(nextIndex, 0, {
      id: generateRandomId(),
      name: sectionName,
    });
    setSongOrder(updatedSongOrder);
    setSelectedIndex(nextIndex);
    setAddSectionSelectKey((k) => k + 1);
  }, [setSongOrder, setSelectedIndex]);

  const lastAddedDisplayLabel =
    lastAddedSectionName &&
    (currentSections.find((o) => o.value === lastAddedSectionName)?.label ??
      lastAddedSectionName);

  const lastAddedSectionKey =
    lastAddedSectionName?.split(/\s+/)[0] ?? "";
  const lastAddedNameColorClass =
    itemSectionTextColorMap.get(lastAddedSectionKey) ?? "text-gray-100";

  const handleRepeatPopoverOpenChange = (open: boolean) => {
    setRepeatPopoverOpen(open);
    if (!open) {
      setLastAddedSectionName(null);
    }
  };

  const addSectionFromPicker = (nextSection: string) => {
    if (!nextSection) return;
    appendSectionOfType(nextSection);
    setLastAddedSectionName(nextSection);
    setRepeatPopoverOpen(true);
  };

  const handleAddAgain = () => {
    if (!lastAddedSectionName) return;
    appendSectionOfType(lastAddedSectionName);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <DndContext onDragEnd={onDragEnd} sensors={sensors}>
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <h3 className="shrink-0 text-base font-semibold text-gray-100">
            Song order
          </h3>
          <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-white/10 p-2">
            <ul
              id="song-sections-list"
              className="scrollbar-variable flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden"
              ref={setNodeRef}
            >
              {songOrder.length === 0 ? (
                <li className="shrink-0 px-1 py-6 text-center text-sm leading-snug text-gray-400">
                  No sections in the order yet. Use{" "}
                  <span className="font-medium text-gray-300">Add section</span>{" "}
                  or add lyrics—new sections can follow your "Add to Song Order"
                  setting.
                </li>
              ) : (
                <SortableContext items={songOrder.map(({ id }) => id)}>
                  {songOrder.map(({ id, name }, index) => {
                    const section = currentSections.find(({ value }) => value === name);
                    const occurrenceNumber = songOrder
                      .slice(0, index + 1)
                      .filter((entry) => entry.name === name).length;
                    return (
                    <SongSection
                      key={id}
                      name={name}
                      index={index}
                      id={id}
                      selectedIndex={selectedIndex}
                      setSelectedIndex={setSelectedIndex}
                      linkedSectionName={linkedSectionName}
                      occurrenceNumber={occurrenceNumber}
                      totalCount={songOrder.length}
                      sectionLabel={section?.label ?? name}
                      onMove={moveOccurrence}
                      onRemove={removeOccurrence}
                      disabled={disabled}
                    />
                  );})}
                </SortableContext>
              )}
            </ul>
          </div>
          <Popover
            open={repeatPopoverOpen && Boolean(lastAddedSectionName)}
            onOpenChange={handleRepeatPopoverOpenChange}
            modal={false}
          >
            <PopoverAnchor asChild>
              <div className="shrink-0">
                <Select
                  key={addSectionSelectKey}
                  className="sr-only"
                  options={currentSections}
                  value=""
                  onChange={addSectionFromPicker}
                  id="song-order-add-section-select"
                  hideLabel
                  label="Add section"
                  backgroundColor="bg-black/40"
                  textColor="text-white"
                  chevronColor="text-white"
                  contentBackgroundColor="bg-gray-900"
                  contentTextColor="text-white"
                />
                <Button
                  variant="primary"
                  svg={Plus}
                  color="#22d3ee"
                  iconSize="sm"
                  onClick={() => {
                    setRepeatPopoverOpen(false);
                    setLastAddedSectionName(null);
                    const trigger = document.getElementById(
                      "song-order-add-section-select",
                    );
                    if (trigger instanceof HTMLButtonElement) {
                      trigger.click();
                    }
                  }}
                  className="h-9 w-full justify-center gap-2"
                  disabled={disabled || currentSections.length === 0}
                >
                  Add section
                </Button>
              </div>
            </PopoverAnchor>
            <PopoverContent
              side="left"
              align="end"
              sideOffset={8}
              className="w-auto max-w-[min(18rem,calc(100vw-2rem))] border border-gray-600 bg-gray-800 p-3 text-white shadow-lg"
              onOpenAutoFocus={(e) => e.preventDefault()}
            >
              <p className="text-sm font-medium text-gray-300">
                Added{" "}
                <span
                  className={cn("font-semibold", lastAddedNameColorClass)}
                >
                  {lastAddedDisplayLabel ?? "section"}
                </span>
                .
              </p>
              <div className="mt-3 flex justify-end">
                <Button
                  type="button"
                  variant="primary"
                  className="text-sm"
                  svg={Plus}
                  color="#22d3ee"
                  iconSize="sm"
                  onClick={handleAddAgain}
                >
                  Add again
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </DndContext>
    </div>
  );
};

export default SongSections;
