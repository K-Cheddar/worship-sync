import { Home as HomeIcon, LoaderCircle, MoreHorizontal } from "lucide-react";
import type { PrimaryDestination } from "../../utils/primaryNavigation";
import Icon from "../Icon/Icon";
import { cn } from "../../utils/cnHelper";

const fallbackIcons = { home: HomeIcon, more: MoreHorizontal };

export const PRIMARY_NAVIGATION_ITEM_CLASS =
  "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1 text-[11px] leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300";

export const getPrimaryNavigationItemToneClassName = (active: boolean) =>
  active
    ? "font-semibold text-white"
    : "font-medium text-gray-400 hover:text-gray-200";

export const PrimaryNavigationItemContent = ({
  destination,
  active,
  pending = false,
}: {
  destination: PrimaryDestination;
  active: boolean;
  pending?: boolean;
}) => {
  const DestinationIcon = destination.icon ?? fallbackIcons[destination.id as keyof typeof fallbackIcons] ?? MoreHorizontal;

  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "flex size-7 items-center justify-center rounded-full transition-colors",
          active ? "bg-cyan-500/15 text-cyan-300" : "text-gray-400",
        )}
      >
        {pending ? <LoaderCircle className="size-4 animate-spin" /> : <Icon svg={DestinationIcon} size="sm" />}
      </span>
      <span data-primary-navigation-label className="max-w-full whitespace-normal break-words text-center text-[10px] leading-[1.05] md:text-[11px]">
        {destination.label}
      </span>
    </>
  );
};
