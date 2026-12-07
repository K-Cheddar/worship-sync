import Button from "../../components/Button/Button";
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { itemSectionBgColorMap } from "../../utils/slideColorMap";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import cn from "classnames";
import {
  songOrderSectionSelectedClass,
  songOrderSectionUnselectedClass,
  songOrderSectionLinkedClass,
} from "../../utils/sortableRowStyles";

type SongSectionProps = {
  name: string;
  index: number;
  id: string;
  selectedIndex: number;
  setSelectedIndex: (index: number) => void;
  linkedSectionName?: string | null;
  occurrenceNumber: number;
  totalCount: number;
  sectionLabel: string;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  disabled?: boolean;
};

const SongSection = ({
  name,
  index,
  id,
  selectedIndex,
  setSelectedIndex,
  linkedSectionName,
  occurrenceNumber,
  totalCount,
  sectionLabel,
  onMove,
  onRemove,
  disabled = false,
}: SongSectionProps) => {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({
      id,
      disabled,
    });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const sectionKey = name.split(/\s+/)[0] ?? "";
  const accentBarClass =
    itemSectionBgColorMap.get(sectionKey) ?? "bg-stone-600";

  const isSelected = selectedIndex === index;
  const isLinked = !isSelected && !!linkedSectionName && name === linkedSectionName;

  return (
    <li
      id={`song-section-${index}`}
      className={cn(
        "flex shrink-0 items-stretch overflow-hidden rounded-md border transition-colors",
        isSelected
          ? songOrderSectionSelectedClass
          : isLinked
            ? songOrderSectionLinkedClass
            : songOrderSectionUnselectedClass,
      )}
      style={style}
      ref={setNodeRef}
      onClick={() => setSelectedIndex(index)}
    >
      <div
        className={cn(
          "w-1.5 shrink-0 self-stretch",
          accentBarClass,
        )}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-1 pl-2 max-lg:py-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
          onClick={() => setSelectedIndex(index)}
          aria-current={isSelected ? "step" : undefined}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-gray-100">{sectionLabel}</span>
            <span className="block truncate text-xs text-gray-400">
              {name} occurrence {occurrenceNumber}
            </span>
          </span>
        </button>
        <Button
          className="min-h-10 min-w-10 shrink-0 touch-none"
          variant="tertiary"
          svg={GripVertical}
          aria-label={`Drag to reorder ${sectionLabel}, occurrence ${occurrenceNumber}`}
          disabled={disabled}
          {...attributes}
          {...listeners}
          onClick={(event) => event.stopPropagation()}
        />
        <div className="flex shrink-0 items-center">
          <Button
            className="min-h-10 min-w-10 touch-auto"
            variant="tertiary"
            svg={ArrowUp}
            aria-label={`Move ${sectionLabel}, occurrence ${occurrenceNumber} up`}
            disabled={disabled || index === 0}
            onClick={(event) => { event.stopPropagation(); onMove(index, index - 1); }}
          />
          <Button
            className="min-h-10 min-w-10 touch-auto"
            variant="tertiary"
            svg={ArrowDown}
            aria-label={`Move ${sectionLabel}, occurrence ${occurrenceNumber} down`}
            disabled={disabled || index >= totalCount - 1}
            onClick={(event) => { event.stopPropagation(); onMove(index, index + 1); }}
          />
        </div>
        <Button
          className="min-h-10 min-w-10 shrink-0 touch-auto"
          variant="tertiary"
          svg={Trash2}
          aria-label={`Remove ${sectionLabel}, occurrence ${occurrenceNumber} from song order`}
          disabled={disabled}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(index);
          }}
        />
      </div>
    </li>
  );
};

export default SongSection;
