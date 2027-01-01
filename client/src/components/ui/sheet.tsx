import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";

import { cn } from "@/utils/cnHelper";
import {
  useOverlayPortalContainer,
  useOverlaySafeAreaBoundary,
} from "@/components/FloatingWindow/FloatingWindowPortalContext";

const Sheet = ({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) => {
  return <DialogPrimitive.Root data-slot="sheet" {...props} />;
};

const SheetTrigger = ({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) => {
  return <DialogPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
};

const SheetClose = ({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) => {
  return <DialogPrimitive.Close data-slot="sheet-close" {...props} />;
};

const SheetPortal = ({
  container,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) => {
  const overlayPortalContainer = useOverlayPortalContainer();
  return (
    <DialogPrimitive.Portal
      data-slot="sheet-portal"
      container={container ?? overlayPortalContainer ?? undefined}
      {...props}
    />
  );
};

function SheetOverlay({
  animationEnabled = true,
  className,
  style,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay> & {
  animationEnabled?: boolean;
}) {
  return (
    <DialogPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/25",
        animationEnabled &&
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 duration-400 ease-out",
        className,
      )}
      style={{ pointerEvents: "auto", ...style }}
      {...props}
    />
  );
}

type SheetContentProps = React.ComponentProps<
  typeof DialogPrimitive.Content
> & {
  side?: "left" | "right" | "top" | "bottom";
  /** When set, portals into this element (e.g. `#controller-main`). */
  container?: HTMLElement | null;
  /** When false, no overlay is rendered (e.g. edge drawer without dimming). */
  showOverlay?: boolean;
  /** When false, omits the default corner close control. */
  showClose?: boolean;
  /** Allows a controlled sheet to mount in its initial state without animating. */
  animationEnabled?: boolean;
};

function SheetContent({
  side = "right",
  container,
  showOverlay = true,
  showClose = true,
  animationEnabled = true,
  className,
  children,
  style,
  ...props
}: SheetContentProps) {
  const overlayPortalContainer = useOverlayPortalContainer();
  const safeAreaBounded = useOverlaySafeAreaBoundary();

  return (
    <SheetPortal container={container ?? overlayPortalContainer ?? undefined}>
      {showOverlay ? <SheetOverlay animationEnabled={animationEnabled} /> : null}
      <DialogPrimitive.Content
        data-slot="sheet-content"
        data-testid="sheet-content"
        className={cn(
          "fixed z-50 flex min-h-0 w-full flex-col overflow-hidden border-gray-500/35 bg-sheet-surface text-neutral-100 shadow-xl outline-none",
          !safeAreaBounded && "safe-area-sheet-content",
          animationEnabled && "duration-400 ease-out",
          animationEnabled &&
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
          side === "right" &&
            cn(
              "inset-y-0 right-0 h-full max-h-dvh max-w-md border-l",
              animationEnabled &&
                "data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right",
            ),
          side === "left" &&
            cn(
              "inset-y-0 left-0 h-full max-h-dvh max-w-md border-r",
              animationEnabled &&
                "data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left",
            ),
          side === "top" &&
            cn(
              "inset-x-0 top-0 max-h-[85dvh] border-b",
              animationEnabled &&
                "data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top",
            ),
          side === "bottom" &&
            cn(
              "inset-x-0 bottom-0 max-h-[85dvh] border-t",
              animationEnabled &&
                "data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom",
            ),
          className
        )}
        style={{ pointerEvents: "auto", ...style }}
        {...props}
      >
        {children}
        {showClose ? (
          <DialogPrimitive.Close
            className={cn(
              "ring-offset-background focus:ring-ring absolute flex cursor-pointer items-center justify-center rounded-md p-1.5 text-neutral-200 opacity-80 transition-[opacity,background-color,color] hover:bg-neutral-700/80 hover:text-neutral-50 hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none max-md:size-10 [&_svg]:size-5 max-md:[&_svg]:size-6 [&_svg]:shrink-0",
              safeAreaBounded
                ? "top-4 right-4"
                : "top-[calc(1rem+var(--app-safe-area-top))] right-[calc(1rem+var(--app-safe-area-right))]",
            )}
            aria-label="Close"
          >
            <XIcon className="text-neutral-200" />
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        "flex flex-col gap-1.5 border-b border-gray-600 px-6 py-5 pr-14",
        className
      )}
      {...props}
    />
  );
}

function SheetTitle({
  className,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Title>, "id">) {
  return (
    <DialogPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "text-lg font-semibold tracking-tight text-neutral-100",
        className
      )}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-neutral-300", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetOverlay,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
};
