import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import Button from "../Button/Button";
import {
  Popover,
  PopoverAnchor,
  PopoverArrow,
  PopoverContent,
} from "../ui/Popover";

export type FeatureHintProps = {
  /** Stable, versioned identifier used by the caller's acknowledgement store. */
  featureId: string;
  anchor: ReactElement;
  anchorRef: RefObject<HTMLElement | null>;
  title: string;
  description: ReactNode;
  eligible: boolean;
  open: boolean;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  onAcknowledge: () => void;
};

/** A small, non-modal hint anchored to an existing control. */
const FeatureHint = ({
  featureId,
  anchor,
  anchorRef,
  title,
  description,
  eligible,
  open,
  side = "bottom",
  align = "end",
  sideOffset = 2,
  onAcknowledge,
}: FeatureHintProps) => {
  const [anchorVisible, setAnchorVisible] = useState(false);
  const [competingOverlayOpen, setCompetingOverlayOpen] = useState(false);
  const onAcknowledgeRef = useRef(onAcknowledge);
  onAcknowledgeRef.current = onAcknowledge;
  useEffect(() => {
    const element = anchorRef.current;
    const isVisible = Boolean(
      eligible &&
      element?.isConnected &&
      element.getClientRects().length > 0 &&
      element.ownerDocument.defaultView?.getComputedStyle(element).visibility !== "hidden",
    );
    setAnchorVisible(isVisible);
  }, [anchorRef, eligible]);

  useEffect(() => {
    const ownerDocument = anchorRef.current?.ownerDocument;
    const ownerWindow = ownerDocument?.defaultView;
    if (!eligible || !ownerDocument || !ownerWindow) {
      setCompetingOverlayOpen(false);
      return;
    }

    const updateOverlayState = () => {
      const ownHint = Array.from(ownerDocument.querySelectorAll<HTMLElement>("[data-feature-hint]"))
        .find((element) => element.dataset.featureHint === featureId);
      const overlays = ownerDocument.querySelectorAll<HTMLElement>(
        "[data-radix-popper-content-wrapper], [role='dialog'], [role='menu'], [role='listbox']",
      );
      const hasAnotherOverlay = Array.from(overlays).some(
        (overlay) => !ownHint || !overlay.contains(ownHint),
      );
      setCompetingOverlayOpen(hasAnotherOverlay);
    };

    updateOverlayState();
    const observer = new ownerWindow.MutationObserver(updateOverlayState);
    observer.observe(ownerDocument.body, {
      attributes: true,
      attributeFilter: ["data-state"],
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [anchorRef, eligible, featureId]);

  const visible = eligible && anchorVisible && !competingOverlayOpen && open;
  useEffect(() => {
    if (!visible) return;
    const ownerWindow = anchorRef.current?.ownerDocument.defaultView;
    if (!ownerWindow) return;
    const acknowledgeOnNavigation = () => onAcknowledgeRef.current();
    ownerWindow.addEventListener("popstate", acknowledgeOnNavigation);
    return () => ownerWindow.removeEventListener("popstate", acknowledgeOnNavigation);
  }, [anchorRef, visible]);

  return (
    <Popover
      open={visible}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && visible) onAcknowledge();
      }}
    >
      <PopoverAnchor asChild>{anchor}</PopoverAnchor>
      {visible ? (
        <PopoverContent
          role="group"
          aria-labelledby={`${featureId}-title`}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={12}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          data-feature-hint={featureId}
          className="w-[min(22rem,calc(100vw-3rem))] rounded-xl border border-gray-700 bg-gray-900 p-3 text-white shadow-xl motion-reduce:animate-none motion-reduce:transition-none"
        >
          <PopoverArrow asChild width={16} height={8}>
            <svg aria-hidden="true" viewBox="0 0 16 8" overflow="visible">
              <path d="M0 0 8 8 16 0Z" className="fill-gray-900" />
              <path
                d="M0 0 8 8 16 0"
                className="fill-none stroke-gray-700"
                strokeWidth={1}
                strokeLinejoin="round"
              />
              <path d="M0 -1h16v1H0z" className="fill-gray-900" />
            </svg>
          </PopoverArrow>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 id={`${featureId}-title`} className="text-sm font-semibold leading-5 text-white">
                {title}
              </h2>
              <div className="mt-1 text-xs leading-relaxed text-gray-300">
                {description}
              </div>
              <Button
                type="button"
                variant="tertiary"
                className="mt-2 min-h-[44px] px-2 text-xs text-cyan-200 min-[1024px]:min-h-9"
                onClick={onAcknowledge}
              >
                Got it
              </Button>
            </div>
            <Button
              type="button"
              variant="tertiary"
              svg={X}
              iconSize="sm"
              aria-label="Dismiss feature hint"
              onClick={onAcknowledge}
              className="min-h-[44px] min-w-[44px] shrink-0 p-2 min-[1024px]:min-h-9 min-[1024px]:min-w-9"
            />
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  );
};

export default FeatureHint;
