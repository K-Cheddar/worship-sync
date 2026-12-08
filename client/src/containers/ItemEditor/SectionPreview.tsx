import { useMemo } from "react";
import DisplayWindow from "../../components/DisplayWindow/DisplayWindow";
import { itemSectionBgColorMap } from "../../utils/slideColorMap";
import { ItemSlideType } from "../../types";
import cn from "classnames";
import { useSelector } from "../../hooks";
import { RootState } from "../../store/store";
import Button from "../../components/Button/Button";
import { Minimize2, Maximize2, ChevronLeft, ChevronRight } from "lucide-react";

type SectionPreviewProps = {
  selectedSection: {
    name: string;
    type: string;
  } | null;
  previewSlides: ItemSlideType[];
  isMinimized: boolean;
  onMinimizeToggle: (minimized: boolean) => void;
  mobile?: boolean;
  slideIndex?: number;
  onSlideIndexChange?: (index: number) => void;
};

const SectionPreview = ({
  selectedSection,
  previewSlides,
  isMinimized,
  onMinimizeToggle,
  mobile = false,
  slideIndex = 0,
  onSlideIndexChange,
}: SectionPreviewProps) => {
  const { formattedLyricsPerRow } = useSelector(
    (state: RootState) => state.undoable.present.preferences
  );

  const sectionColor = useMemo(() => {
    if (!selectedSection) return "bg-stone-500";
    return itemSectionBgColorMap.get(selectedSection.type) || "bg-stone-500";
  }, [selectedSection]);

  const columnsPerRow = useMemo(() => {
    return (formattedLyricsPerRow || 4) + 1;
  }, [formattedLyricsPerRow]);

  /** Thumbnail width matches one column of the former full-width grid (density slider). */
  const slideThumbnailWidth = useMemo(() => {
    const gapCount = Math.max(0, columnsPerRow - 1);
    return `calc((100% - ${gapCount * 0.5}rem) / ${columnsPerRow})`;
  }, [columnsPerRow]);

  if (!selectedSection || previewSlides.length === 0) {
    return mobile ? (
      <div className="flex min-h-48 flex-1 items-center justify-center rounded-lg border border-white/15 bg-black/25 p-6 text-center text-sm text-gray-300">
        Select a lyric section or song-order occurrence to preview its slides.
      </div>
    ) : null;
  }

  if (mobile) {
    const safeSlideIndex = Math.max(0, Math.min(slideIndex, previewSlides.length - 1));
    const slide = previewSlides[safeSlideIndex];
    return (
      <section className="flex min-h-0 flex-1 flex-col gap-3" aria-label="Song preview">
        <div className="flex shrink-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className={cn("inline-flex max-w-full rounded-md px-2 py-1 text-base font-semibold", sectionColor)}>
              <span className="truncate">{selectedSection.name}</span>
            </h3>
            <p className="mt-1 text-xs text-gray-300">Preview only · not live output</p>
          </div>
          <span className="shrink-0 text-sm text-gray-300" aria-live="polite">
            Slide {safeSlideIndex + 1} of {previewSlides.length}
          </span>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <div className="relative aspect-video max-h-full w-full overflow-hidden rounded-md border border-white/20 bg-black">
            <DisplayWindow
              displayType="projector"
              showBorder
              boxes={slide.boxes.map((box, index) =>
                index === 0 ? { ...box, background: "", mediaInfo: undefined } : box
              )}
              className="h-full w-full"
            />
          </div>
        </div>
        {previewSlides.length > 1 ? (
          <div className="flex shrink-0 items-center justify-between gap-3">
            <Button
              variant="secondary"
              className="min-h-11 flex-1 justify-center"
              svg={ChevronLeft}
              disabled={safeSlideIndex <= 0}
              onClick={() => onSlideIndexChange?.(safeSlideIndex - 1)}
            >
              Previous slide
            </Button>
            <Button
              variant="secondary"
              className="min-h-11 flex-1 justify-center"
              svg={ChevronRight}
              disabled={safeSlideIndex >= previewSlides.length - 1}
              onClick={() => onSlideIndexChange?.(safeSlideIndex + 1)}
            >
              Next slide
            </Button>
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <div className={cn(
      "border-t border-gray-600 flex flex-col min-h-0 min-w-0 shrink-0",
      isMinimized ? "pt-2" : "pt-4"
    )}>
      <div className="flex items-center justify-between shrink-0">
        <h3 className={cn("text-base font-semibold px-2 py-1 rounded-md", sectionColor)}>
          Preview: {selectedSection.name}
        </h3>
        <Button
          variant="tertiary"
          svg={isMinimized ? Maximize2 : Minimize2}
          onClick={() => onMinimizeToggle(!isMinimized)}
          className="shrink-0"
        />
      </div>
      {!isMinimized && (
        <div className="mt-2 flex min-w-0 flex-nowrap gap-x-2 gap-y-0 overflow-x-auto overflow-y-hidden pb-2 scrollbar-variable">
          {previewSlides.map((slide, index) => (
            <div
              key={slide.id}
              className="flex shrink-0 flex-col justify-start"
              style={{ width: slideThumbnailWidth }}
            >
              <div className="w-full aspect-video shrink-0 relative">
                <DisplayWindow
                  displayType="projector"
                  showBorder
                  boxes={slide.boxes.map((box, i) =>
                    i === 0 ? { ...box, background: "", mediaInfo: undefined } : box
                  )}
                  className="w-full h-full"
                />
              </div>
              <p className="text-xs text-center mt-0.5 text-gray-400">
                Slide {index + 1}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default SectionPreview;
