"use client";

import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { cn } from "@/utils/cnHelper";
import { useOverlayPortalContainer } from "@/components/FloatingWindow/FloatingWindowPortalContext";

const Popover = ({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) => {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
};

const PopoverTrigger = ({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) => {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
};

type PopoverContentProps = React.ComponentProps<
  typeof PopoverPrimitive.Content
> & {
  portal?: boolean;
  /** Render as ordinary layout content instead of a positioned popover. */
  staticContent?: boolean;
};

const PopoverContent = ({
  className,
  align = "center",
  sideOffset = 4,
  portal = true,
  staticContent = false,
  updatePositionStrategy,
  style,
  ...props
}: PopoverContentProps) => {
  const overlayPortalContainer = useOverlayPortalContainer();
  if (staticContent) {
    return <div className={cn("min-h-0", className)} {...props} />;
  }
  const content = (
    <PopoverPrimitive.Content
      data-slot="popover-content"
      align={align}
      sideOffset={sideOffset}
      updatePositionStrategy={
        updatePositionStrategy ?? (overlayPortalContainer ? "always" : undefined)
      }
      style={{ pointerEvents: "auto", ...style }}
      className={cn(
        "scrollbar-portal bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-md border p-4 shadow-md outline-hidden",
        className
      )}
      {...props}
    />
  );

  if (portal) {
    return (
      <PopoverPrimitive.Portal container={overlayPortalContainer ?? undefined}>
        {content}
      </PopoverPrimitive.Portal>
    );
  }
  return content;
};

const PopoverAnchor = ({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) => {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
};

const PopoverArrow = ({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Arrow>) => {
  return <PopoverPrimitive.Arrow data-slot="popover-arrow" {...props} />;
};

const PopoverClose = PopoverPrimitive.Close;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor, PopoverArrow, PopoverClose };
