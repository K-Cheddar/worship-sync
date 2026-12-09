import {
  cloneElement,
  isValidElement,
  type ReactElement,
  useMemo,
  useState,
} from "react";
import cn from "classnames";
import { ChevronDown, ChevronUp, Link2, Link2Off } from "lucide-react";
import Button from "../Button/Button";
import { useDispatch, useSelector } from "../../hooks";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { DISPLAY_OUTPUT_TYPE_LABELS } from "../../utils/displayOutputs";
import {
  selectOutputFollowing,
  selectOutputFollowingName,
  selectOutputMirrorPending,
  setOutputFollowing,
} from "../../store/presentationSlice";
import type { RootState } from "../../store/store";

type MirrorPreviewElement = ReactElement<{ isVisible?: boolean }>;

type MirrorDisplayTileProps = {
  /** The display this controller drives. */
  outputId: string;
  /** Active controller identity used for guarded mirror writes. */
  controllerId?: string;
  /** The one saved mirror source, or empty when None is configured. */
  sourceOutputId: string;
  className?: string;
  /** Read-only current source preview, kept mounted while staged content is shown. */
  sourcePreview?: MirrorPreviewElement;
  /** Read-only independent destination preview, kept mounted across mirror changes. */
  stagedPreview?: MirrorPreviewElement;
  previewsActive?: boolean;
};

const MirrorDisplayTile = ({
  outputId,
  controllerId,
  sourceOutputId,
  className,
  sourcePreview,
  stagedPreview,
  previewsActive = true,
}: MirrorDisplayTileProps) => {
  const [mirrorPreviewState, setMirrorPreviewState] = useState({
    expanded: false,
    hasBeenOpened: false,
  });
  const dispatch = useDispatch();
  const outputs = useSelector(selectDisplayOutputs);
  const followingId = useSelector((state: RootState) =>
    selectOutputFollowing(state, outputId),
  );
  const followingName = useSelector((state: RootState) =>
    selectOutputFollowingName(state, outputId),
  );
  const isFollowingPending = useSelector((state: RootState) =>
    selectOutputMirrorPending(state, outputId),
  );
  const configuredSource = outputs.find(
    (candidate) => candidate.id === sourceOutputId && candidate.enabled,
  );
  const followingSource = outputs.find((candidate) => candidate.id === followingId);
  const isFollowing = Boolean(followingId);
  const isMirrorPreviewCollapsed = !mirrorPreviewState.expanded;

  const labelForOutput = useMemo(() => {
    const nameCounts = new Map<string, number>();
    for (const candidate of outputs) {
      const key = candidate.name.trim().toLocaleLowerCase();
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    return (candidate: (typeof outputs)[number]) =>
      (nameCounts.get(candidate.name.trim().toLocaleLowerCase()) ?? 0) > 1
        ? `${candidate.name} (${DISPLAY_OUTPUT_TYPE_LABELS[candidate.type]})`
        : candidate.name;
  }, [outputs]);
  const mirrorStatusMessage = isFollowingPending
    ? "Saving mirror change…"
    : isFollowing
      ? `Mirroring ${followingSource ? labelForOutput(followingSource) : followingName || followingId}`
      : "";

  const sourcePreviewContent = isValidElement(sourcePreview)
    ? cloneElement(sourcePreview as MirrorPreviewElement, {
        isVisible: previewsActive && !isFollowing && !isMirrorPreviewCollapsed,
      })
    : sourcePreview;
  const stagedPreviewContent = isValidElement(stagedPreview)
    ? cloneElement(stagedPreview as MirrorPreviewElement, {
        isVisible: previewsActive && isFollowing && !isMirrorPreviewCollapsed,
      })
    : stagedPreview;
  const isMirrorPreviewAvailable = Boolean(
    sourcePreview || stagedPreview,
  );
  const mirrorPreviewId = `mirror-display-preview-${outputId}`;
  const mirrorStatusId = `mirror-display-status-${outputId}`;

  if (!configuredSource && !isFollowing) return null;

  return (
    <div
      className={cn("flex w-full flex-col items-center gap-2", className)}
      aria-busy={isFollowingPending}
    >
      <div className="flex w-full items-center gap-1">
        <Button
          svg={isFollowing ? Link2Off : Link2}
          variant={isFollowing ? "secondary" : "tertiary"}
          className="min-w-0 flex-1 justify-center text-sm"
          aria-label={isFollowing ? "Stop mirroring" : `Mirror ${configuredSource ? labelForOutput(configuredSource) : "display"}`}
          aria-pressed={isFollowing}
          disabled={isFollowingPending || (!isFollowing && !configuredSource)}
          title={mirrorStatusMessage || undefined}
          aria-describedby={mirrorStatusMessage ? mirrorStatusId : undefined}
          onClick={() =>
            dispatch(
              setOutputFollowing({
                outputId,
                controllerId,
                followingOutputId: isFollowing ? "" : configuredSource?.id ?? "",
                followingOutputName: isFollowing ? "" : configuredSource?.name ?? "",
              }),
            )
          }
        >
          {isFollowing
            ? "Stop mirroring"
            : `Mirror ${configuredSource ? labelForOutput(configuredSource) : "display"}`}
        </Button>
        {isMirrorPreviewAvailable && (
          <Button
            svg={isMirrorPreviewCollapsed ? ChevronDown : ChevronUp}
            variant="tertiary"
            padding="p-1"
            gap="gap-0"
            iconSize="sm"
            className="shrink-0 justify-center"
            style={{ width: 40, height: 40, minWidth: 40, minHeight: 40 }}
            aria-label={isMirrorPreviewCollapsed ? "Expand mirror display preview" : "Collapse mirror display preview"}
            aria-expanded={!isMirrorPreviewCollapsed}
            aria-controls={mirrorPreviewId}
            title={isMirrorPreviewCollapsed ? "Expand mirror display preview" : "Collapse mirror display preview"}
            onClick={() =>
              setMirrorPreviewState(({ expanded, hasBeenOpened }) => ({
                expanded: !expanded,
                hasBeenOpened: hasBeenOpened || !expanded,
              }))
            }
          />
        )}
      </div>

      {mirrorStatusMessage && (
        <span
          id={mirrorStatusId}
          data-testid={`mirror-status-${outputId}`}
          className="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {mirrorStatusMessage}
        </span>
      )}
      {isFollowing && (!followingSource?.enabled || followingId !== sourceOutputId) && (
        <p className="w-full text-xs text-amber-200">
          {followingSource?.enabled
            ? "This source is no longer configured. Stop mirroring to return to staged content."
            : "The source is unavailable. Stop mirroring to return to staged content."}
        </p>
      )}

      {isMirrorPreviewAvailable && mirrorPreviewState.hasBeenOpened && (
        <div
          id={mirrorPreviewId}
          className="mt-2 w-full"
          hidden={isMirrorPreviewCollapsed}
          data-testid={`mirror-secondary-preview-${outputId}`}
        >
          {sourcePreview ? (
            <div
              className="w-full"
              data-testid={`mirror-source-preview-${outputId}`}
              hidden={isFollowing}
            >
              {sourcePreviewContent}
            </div>
          ) : null}

          {stagedPreview ? (
            <div
              className="w-full"
              data-testid={`staged-preview-${outputId}`}
              hidden={!isFollowing}
            >
              {stagedPreviewContent}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};

export default MirrorDisplayTile;
