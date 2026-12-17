import { useSelector } from "../hooks";
import { useOutputForSurface } from "../hooks/useOutputForSurface";
import {
  selectDisplayRenderIdentity,
  selectDisplayRenderSlot,
} from "../store/presentationSlice";
import FullscreenPresentation from "../containers/FullscreenPresentation";
import { useWakeLock } from "../hooks/useWakeLock";
import { useHideProjectorCursor } from "../hooks/useHideProjectorCursor";
import { useResolvedDisplaySettings } from "../hooks/useResolvedDisplaySettings";

import DisplayBoardTakeover from "../components/DisplayWindow/DisplayBoardTakeover";

/**
 * Windowed projector output: draggable, with a button to go fullscreen.
 *
 * A screen marked headless renders the bare full-frame output instead. That flag
 * is a per-screen setting rather than a separate surface type, so one machine in
 * the booth can keep its fullscreen button while the ceiling projector showing
 * the same display has no chrome at all.
 */
const Projector = () => {
  const output = useOutputForSurface("projector");
  const { isHeadless } = useResolvedDisplaySettings(output.id);
  const renderIdentity = useSelector((state) =>
    selectDisplayRenderIdentity(state, output.id, "effective", "projector"),
  );
  const renderSlot = useSelector((state) =>
    selectDisplayRenderSlot(state, renderIdentity, "projector"),
  );
  const boardAliasId = renderSlot.boardAliasId;
  const projectorInfo = renderSlot.info;
  const prevProjectorInfo = renderSlot.prevInfo;
  const projectorTimer = useSelector((state) =>
    state.timers.timers.find((timer) => timer.id === projectorInfo.timerId),
  );
  const prevProjectorTimer = useSelector((state) =>
    state.timers.timers.find((timer) => timer.id === prevProjectorInfo.timerId),
  );

  useWakeLock();
  // Board takeover is output-only on an already-linked projector. Headless mode
  // still hides the cursor once content is up; chromeed windowed mode keeps it
  // so the operator can use the fullscreen control.
  useHideProjectorCursor(Boolean(boardAliasId) || isHeadless);

  // A board sent to this projector replaces its presentation content, the same
  // swap the monitor does.
  if (boardAliasId) {
    return <DisplayBoardTakeover aliasId={boardAliasId} outputId={output.id} renderIdentity={renderIdentity} />;
  }

  return (
    <FullscreenPresentation
      outputId={output.id}
      renderIdentity={renderIdentity}
      isHeadless={isHeadless}
      displayInfo={projectorInfo}
      prevDisplayInfo={prevProjectorInfo}
      timerInfo={projectorTimer}
      prevTimerInfo={prevProjectorTimer}
    />
  );
};

export default Projector;
