import type { ComponentType, Ref, SVGProps } from "react";
import Button from "../Button/Button";
import { cn } from "@/utils/cnHelper";

export type ContextualQuickLinkItem = {
  id: string;
  label: string;
  ariaLabel: string;
  tooltip: string;
  statusDescription: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  isExpanded: boolean;
  isActive?: boolean;
  isWarning?: boolean;
  onClick: () => void;
};

type ContextualQuickLinkProps = ContextualQuickLinkItem & {
  onAction?: () => void;
  isTouchTarget?: boolean;
  measurementRef?: Ref<HTMLLIElement>;
  isMeasurement?: boolean;
  measurementClassName?: string;
};

const ContextualQuickLink = ({
  id,
  label,
  ariaLabel,
  tooltip,
  statusDescription,
  icon: Icon,
  isExpanded,
  isActive = false,
  isWarning = false,
  onClick,
  onAction,
  isTouchTarget = false,
  measurementRef,
  isMeasurement = false,
  measurementClassName,
}: ContextualQuickLinkProps) => {
  const statusId = `contextual-quick-link-status-${id}`;

  return (
    <li
      ref={measurementRef}
      aria-hidden={isMeasurement || undefined}
      inert={isMeasurement || undefined}
      data-quick-link-tile={isMeasurement ? undefined : "true"}
      data-contextual-quick-link={isMeasurement ? undefined : id}
      data-measure={isMeasurement ? "contextual-quick-link-tile" : undefined}
      className={cn(
        "w-full rounded",
        measurementClassName,
        isExpanded && !isActive && !isWarning && "bg-white/10 ring-1 ring-white/30",
      )}
    >
      <Button
        type="button"
        onClick={() => {
          onClick();
          onAction?.();
        }}
        variant="none"
        padding="p-0"
        tabIndex={isMeasurement ? -1 : undefined}
        className={cn(
          "flex w-full items-center justify-center rounded border font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400",
          isTouchTarget
            ? "h-[44px] min-h-[44px] flex-col gap-0.5 px-1 py-1"
            : "h-[32px] flex-col gap-px px-1 py-0",
          isWarning
            ? "border-amber-400/60 bg-amber-950/20 text-amber-200 hover:bg-amber-900/30"
            : isActive
              ? "border-green-500/60 bg-green-950/20 text-green-300 hover:bg-green-900/30"
              : "border-gray-500 text-gray-200 hover:bg-white/10",
          isExpanded && !isActive && !isWarning && "bg-white/10",
        )}
        aria-label={ariaLabel}
        aria-pressed={isExpanded}
        aria-describedby={isMeasurement ? undefined : statusId}
        title={tooltip}
      >
        <span
          aria-hidden="true"
          className="flex shrink-0 items-center justify-center"
        >
          <Icon
            className={cn(
              "shrink-0",
              isTouchTarget ? "size-[20px]" : "size-[14px]",
            )}
            strokeWidth={1.8}
          />
        </span>
        <span
          className="w-full truncate px-0.5 text-center text-[clamp(8px,0.65vw,11.2px)] leading-none"
        >
          {label}
        </span>
      </Button>
      {!isMeasurement && (
        <span id={statusId} className="sr-only">
          {statusDescription}
        </span>
      )}
    </li>
  );
};

export default ContextualQuickLink;
