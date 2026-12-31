import Button from "../../components/Button/Button";
import { GripVertical, Trash2 } from "lucide-react";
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
  onRemove,
  disabled = false,
}: SongSectionProps) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
  } = useSortable({ id, disabled });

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
        "flex min-w-0 shrink-0 items-stretch overflow-hidden rounded-md border transition-colors",
        isSelected
          ? songOrderSectionSelectedClass
          : isLinked
            ? songOrderSectionLinkedClass
            : songOrderSectionUnselectedClass,
      )}
      style={style}
      ref={setNodeRef}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        disabled={disabled}
        className="flex min-w-0 flex-1 cursor-grab touch-pan-y items-stretch text-left active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${name}, occurrence ${occurrenceNumber}`}
        aria-current={isSelected ? "step" : undefined}
        onClick={() => setSelectedIndex(index)}
      >
        <span
          className={cn("w-1.5 shrink-0 self-stretch", accentBarClass)}
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 items-center gap-1 py-1.5 pr-1 pl-2 max-lg:py-2">
          <GripVertical
            className="size-3.5 shrink-0 text-gray-500"
            aria-hidden
          />
          <span
            className="min-w-0 flex-1 truncate text-sm font-medium text-gray-100"
            title={name}
          >
            {name}
          </span>
        </span>
      </button>
      <Button
        className="min-h-[32px] min-w-8 shrink-0 self-center touch-auto max-lg:min-h-10 max-lg:min-w-10"
        variant="tertiary"
        svg={Trash2}
        iconSize="sm"
        aria-label={`Remove ${name}, occurrence ${occurrenceNumber} from song order`}
        disabled={disabled}
        onPointerDown={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onRemove(index);
        }}
      />
    </li>
  );
};

export default SongSection;
