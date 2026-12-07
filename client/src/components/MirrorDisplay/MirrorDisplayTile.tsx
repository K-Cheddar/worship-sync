import { cloneElement, isValidElement, type ReactElement, type ReactNode, useMemo } from "react";
import cn from "classnames";
import { Link2, Link2Off } from "lucide-react";
import Button from "../Button/Button";
import { useDispatch, useSelector } from "../../hooks";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { DISPLAY_OUTPUT_TYPE_LABELS } from "../../utils/displayOutputs";
import Select from "../Select/Select";
import {
  selectOutputFollowing,
  selectOutputFollowingName,
  selectOutputMirrorPending,
  setOutputFollowing,
} from "../../store/presentationSlice";
import type { RootState } from "../../store/store";

type MirrorDisplayTileProps = {
  /** The display this controller drives. */
  outputId: string;
  /** Active controller identity used for legacy-source compatibility checks. */
  controllerId?: string;
  /** Church-configured displays supported by this destination's render profile. */
  sourceOutputIds: string[];
  /** Preferred quick action; falls back to the first configured source. */
  preferredSourceId?: string;
  className?: string;
  stagedPreview?: ReactNode;
  stagedPreviewActive?: boolean;
};

/**
 * Put this controller's display on another display's content, and take it back.
 *
 * Pinned rather than buried in a menu: joining the main screen for a sermon and
 * leaving it again are live gestures made under time pressure, and the operator
 * has to be able to see at a glance which of the two states they are in.
 *
 * Mirroring does not send anything. It points this display at another one, so
 * whatever the operator stages here keeps arriving unseen and is on screen the
 * instant they stop.
 */
const MirrorDisplayTile = ({
  outputId,
  controllerId,
  sourceOutputIds,
  preferredSourceId = "",
  className,
  stagedPreview,
  stagedPreviewActive = true,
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
  const output = outputs.find((candidate) => candidate.id === outputId);

  const sources = useMemo(
    () =>
      outputs.filter(
        (output) => output.enabled && sourceOutputIds.includes(output.id),
      ),
    [outputs, sourceOutputIds],
  );
  const followingSource = outputs.find((output) => output.id === followingId);
  const followingSourceAllowed = sources.some(
    (source) => source.id === followingId,
  );
  const followingSourceExists = Boolean(followingSource);
  const followingSourceName = followingSource
    ? `${followingSource.name} (${DISPLAY_OUTPUT_TYPE_LABELS[followingSource.type]})`
    : followingName ?? followingId;
  const preferredSource =
    sources.find((source) => source.id === preferredSourceId) ?? sources[0];
  const sourceOptions = [
    ...(followingId && !sources.some((source) => source.id === followingId)
      ? [{
          value: followingId,
          label: `${followingSourceName} (Unavailable)`,
          disabled: true,
        }]
      : []),
    ...sources.map((source) => ({
      value: source.id,
      label: `${source.name} (${DISPLAY_OUTPUT_TYPE_LABELS[source.type]})`,
    })),
  ];
  const selectedSourceId = followingId || preferredSource?.id || "";
  const stagedPreviewContent = isValidElement(stagedPreview)
    ? cloneElement(
        stagedPreview as ReactElement<{ isVisible?: boolean }>,
        { isVisible: stagedPreviewActive && Boolean(followingId) },
      )
    : stagedPreview;

  if (sources.length === 0 && !followingId) return null;

  return (
    <div
      className={cn(
        "flex min-h-10 w-full flex-col items-center gap-2",
        className,
      )}
      aria-busy={isFollowingPending}
    >
      <div className="flex w-full items-center gap-2">
        {preferredSource && (
          <Button
            svg={Link2}
            variant={followingId === preferredSource.id ? "secondary" : "tertiary"}
            className="min-w-0 flex-1 justify-center text-sm"
            aria-pressed={followingId === preferredSource.id}
            disabled={isFollowingPending}
            onClick={() =>
              dispatch(
                setOutputFollowing({
                  outputId,
                  controllerId,
                  followingOutputId: preferredSource.id,
                  followingOutputName: preferredSource.name,
                }),
              )
            }
          >
            {`Mirror ${preferredSource.name} (${DISPLAY_OUTPUT_TYPE_LABELS[preferredSource.type]})`}
          </Button>
        )}
        {sources.length > 1 && (
          <Select
            className="w-12 shrink-0"
            hideLabel
            aria-label={`Choose mirror source for ${output?.name ?? outputId}`}
            value={selectedSourceId}
            options={sourceOptions}
            disabled={isFollowingPending}
            onChange={(sourceId) => {
              const source = sources.find((candidate) => candidate.id === sourceId);
              if (source) {
                dispatch(
                  setOutputFollowing({
                    outputId,
                    controllerId,
                    followingOutputId: source.id,
                    followingOutputName: source.name,
                  }),
                );
              }
            }}
            placeholder="Source"
          />
        )}
        {followingId && (
          <Button
            svg={Link2Off}
            variant="secondary"
            className="shrink-0 justify-center text-sm"
            aria-label="Stop mirroring"
            aria-pressed={Boolean(followingId)}
            disabled={isFollowingPending}
            onClick={() =>
              dispatch(setOutputFollowing({ outputId, controllerId, followingOutputId: "" }))
            }
          >
            Stop
          </Button>
        )}
      </div>
      {isFollowingPending && (
        <p className="w-full text-xs text-gray-300" role="status" aria-live="polite">
          Saving mirror change…
        </p>
      )}
      {followingId && (
        <div className="w-full" data-testid={`mirror-status-${outputId}`}>
          <div
            className={cn(
              "flex items-center gap-2 text-xs",
              followingSourceAllowed ? "text-gray-300" : "text-amber-300",
            )}
          >
            {followingSourceAllowed ? (
              <>
                <span className="rounded bg-cyan-900/60 px-1.5 py-0.5 font-semibold text-cyan-100">
                  Mirroring {followingSourceName}
                </span>
              </>
            ) : followingSourceExists ? (
              <span>
                {`${followingSourceName} is disabled or no longer allowed. Stop to restore staged content.`}
              </span>
            ) : (
              <span>
                Mirror source unavailable: {followingSourceName}
              </span>
            )}
          </div>
        </div>
      )}
      {stagedPreview ? (
        <div
          className="mt-2 w-full"
          data-testid={`staged-preview-${outputId}`}
          hidden={!followingId}
        >
          {stagedPreviewContent}
        </div>
      ) : null}
    </div>
  );
};

export default MirrorDisplayTile;
