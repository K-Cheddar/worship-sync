import type { CSSProperties, ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { cn } from "../../utils/cnHelper";

type SortableDisplayOutputRowProps = {
  id: string;
  name: string;
  children: ReactNode;
  canReorder?: boolean;
  className?: string;
};

type DisplayOutputRowProps = {
  children: ReactNode;
  className?: string;
  dragHandle?: ReactNode;
  style?: CSSProperties;
  setNodeRef?: (node: HTMLLIElement | null) => void;
};

const DisplayOutputRow = ({
  children,
  className,
  dragHandle,
  style,
  setNodeRef,
}: DisplayOutputRowProps) => (
  <li
    ref={setNodeRef}
    style={style}
    className={cn(
      "flex min-w-0 w-full items-start gap-2 rounded-md border border-white/12 bg-black/30 p-3",
      className,
    )}
  >
    {dragHandle}
    <div className="min-w-0 flex-1">{children}</div>
  </li>
);

const DraggableDisplayOutputRow = ({
  id,
  name,
  children,
  className,
}: SortableDisplayOutputRowProps) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  return (
    <DisplayOutputRow
      className={cn(className, isDragging && "opacity-60")}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      setNodeRef={setNodeRef}
      dragHandle={(
        <button
          type="button"
          className="mt-1 shrink-0 cursor-grab text-gray-400 hover:text-white active:cursor-grabbing"
          aria-label={`Reorder ${name}`}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={16} aria-hidden />
        </button>
      )}
    >
      {children}
    </DisplayOutputRow>
  );
};

/**
 * One draggable display row.
 *
 * The drag listeners sit on the grip alone. Putting them on the row would fight
 * the name field and the toggles inside it, and an operator dragging a display
 * during a service should never risk renaming it by accident.
 */
const SortableDisplayOutputRow = (props: SortableDisplayOutputRowProps) =>
  props.canReorder
    ? <DraggableDisplayOutputRow {...props} />
    : <DisplayOutputRow {...props} />;

export default SortableDisplayOutputRow;
