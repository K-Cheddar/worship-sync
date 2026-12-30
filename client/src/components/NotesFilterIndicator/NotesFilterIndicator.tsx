import { Filter, EyeOff, X } from "lucide-react";
import { cn } from "../../utils/cnHelper";
import Button from "../Button/Button";

type NotesFilterIndicatorProps = {
  label: string;
  description?: string;
  hidden?: boolean;
  theme?: "dark" | "light";
  className?: string;
  onOpen: () => void;
  onClear: () => void;
};

/** A transient status chip that opens the existing Notes controls or clears them. */
const NotesFilterIndicator = ({
  label,
  description = label,
  hidden = false,
  theme = "dark",
  className,
  onOpen,
  onClear,
}: NotesFilterIndicatorProps) => {
  const surfaceClassName = theme === "light"
    ? "border-slate-300 bg-white text-slate-800"
    : "border-gray-600 bg-gray-800 text-gray-100";
  const actionHoverClassName = theme === "light"
    ? "hover:bg-slate-100 active:bg-slate-200"
    : "hover:bg-gray-700 active:bg-gray-600";

  return (
    <div
      role="group"
      aria-label={`Active Notes filter: ${description}`}
      className={cn(
        "inline-flex max-w-full shrink-0 items-center overflow-hidden rounded-full border",
        surfaceClassName,
        className,
      )}
    >
      <Button
        type="button"
        variant="none"
        svg={hidden ? EyeOff : Filter}
        iconSize="xs"
        className={cn(
          "min-w-0 justify-start gap-1.5 rounded-none border-0 px-2 py-1 text-xs",
          actionHoverClassName,
          "max-md:min-h-[44px] max-md:min-w-[44px] max-md:justify-center max-md:px-2",
        )}
        aria-label={`Open Notes filters: ${description}`}
        title={description}
        onClick={onOpen}
      >
        <span className="min-w-0 truncate max-md:sr-only">{label}</span>
      </Button>
      <span className={cn("h-4 w-px", theme === "light" ? "bg-slate-300" : "bg-gray-600")} aria-hidden />
      <Button
        type="button"
        variant="none"
        svg={X}
        iconSize="xs"
        className={cn(
          "rounded-none border-0 px-1.5 py-1",
          actionHoverClassName,
          "max-md:min-h-[44px] max-md:min-w-[44px] max-md:px-2",
        )}
        aria-label={`Clear Notes filter: ${description}`}
        title="Show all notes"
        onClick={onClear}
      />
    </div>
  );
};

export default NotesFilterIndicator;
