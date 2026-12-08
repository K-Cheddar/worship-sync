import {
  cloneElement,
  isValidElement,
  type ReactElement,
  useMemo,
} from "react";
import cn from "classnames";
import { Link2, Link2Off } from "lucide-react";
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
  /** Existing tile that shows the source when it is assigned to this controller. */
  sourcePreviewLocation?: string;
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
  sourcePreviewLocation,
  stagedPreview,
  previewsActive = true,
}: MirrorDisplayTileProps) => {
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

  const sourcePreviewContent = isValidElement(sourcePreview)
    ? cloneElement(sourcePreview as MirrorPreviewElement, {
        isVisible: previewsActive && !isFollowing,
      })
    : sourcePreview;
  const stagedPreviewContent = isValidElement(stagedPreview)
    ? cloneElement(stagedPreview as MirrorPreviewElement, {
        isVisible: previewsActive && isFollowing,
      })
    : stagedPreview;

  if (!configuredSource && !isFollowing) return null;

  return (
    <div
      className={cn("flex min-h-10 w-full flex-col items-center gap-2", className)}
      aria-busy={isFollowingPending}
    >
      <Button
        svg={isFollowing ? Link2Off : Link2}
        variant={isFollowing ? "secondary" : "tertiary"}
        className="w-full min-w-0 justify-center text-sm"
        aria-label={isFollowing ? "Stop mirroring" : `Mirror ${configuredSource ? labelForOutput(configuredSource) : "display"}`}
        aria-pressed={isFollowing}
        disabled={isFollowingPending || (!isFollowing && !configuredSource)}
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

      {isFollowingPending && (
        <p className="w-full text-xs text-gray-300" role="status" aria-live="polite">
          Saving mirror change…
        </p>
      )}

      {isFollowing && (
        <div className="w-full" data-testid={`mirror-status-${outputId}`}>
          <p className="text-xs text-gray-300">
            {`Mirroring ${followingSource ? labelForOutput(followingSource) : followingName || followingId}`}
          </p>
          {(!followingSource?.enabled || followingId !== sourceOutputId) && (
            <p className="mt-1 text-xs text-amber-200">
              {followingSource?.enabled
                ? "This source is no longer configured. Stop mirroring to return to staged content."
                : "The source is unavailable. Stop mirroring to return to staged content."}
            </p>
          )}
        </div>
      )}

      {sourcePreview || sourcePreviewLocation ? (
        <div
          className="mt-2 w-full"
          data-testid={`mirror-source-preview-${outputId}`}
          hidden={isFollowing}
        >
          {sourcePreviewContent ?? (
            <p className="text-xs text-gray-400">
              Inspect {sourcePreviewLocation} in its display preview.
            </p>
          )}
        </div>
      ) : null}

      {stagedPreview ? (
        <div
          className="mt-2 w-full"
          data-testid={`staged-preview-${outputId}`}
          hidden={!isFollowing}
        >
          {stagedPreviewContent}
        </div>
      ) : null}
    </div>
  );
};

export default MirrorDisplayTile;
