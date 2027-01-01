import { useSelector } from "../hooks";
import {
  useOutputForSurface,
  useWindowKeyForSurface,
} from "../hooks/useOutputForSurface";
import {
  selectDisplayRenderIdentity,
  selectDisplayRenderSlot,
} from "../store/presentationSlice";
import DisplayWindow from "../components/DisplayWindow/DisplayWindow";
import { useWakeLock } from "../hooks/useWakeLock";
import { useCloseOnEscape } from "../hooks/useCloseOnEscape";
import { useCallback } from "react";

const Stream = () => {
  const output = useOutputForSurface("stream");
  const windowKey = useWindowKeyForSurface("stream");
  const renderIdentity = useSelector((state) =>
    selectDisplayRenderIdentity(state, output.id, "effective", "stream"),
  );
  const renderSlot = useSelector((state) =>
    selectDisplayRenderSlot(state, renderIdentity, "stream"),
  );
  const streamInfo = renderSlot.info;
  const prevStreamInfo = renderSlot.prevInfo;
  const streamItemContentBlocked = renderSlot.itemContentBlocked;
  const streamTimer = useSelector((state) =>
    state.timers.timers.find((timer) => timer.id === streamInfo.timerId),
  );
  const prevStreamTimer = useSelector((state) =>
    state.timers.timers.find((timer) => timer.id === prevStreamInfo.timerId),
  );

  useWakeLock();

  // Escape closes this stream's window, the same way the monitor and projector
  // windows behave. Keyed by output so one stream cannot close another.
  const closeWindow = useCallback(async () => {
    if (window.electronAPI) {
      await window.electronAPI.closeWindow(windowKey);
    }
  }, [windowKey]);

  useCloseOnEscape(closeWindow);

  return (
    <DisplayWindow
      boxes={streamInfo.slide?.boxes || []}
      prevBoxes={prevStreamInfo.slide?.boxes || []}
      outputId={output.id}
      renderIdentity={renderIdentity}
      currentItemId={streamInfo.itemId}
      slideIndex={streamInfo.slideIndex}
      displayType={streamInfo.displayType}
      participantOverlayInfo={streamInfo.participantOverlayInfo}
      prevParticipantOverlayInfo={prevStreamInfo.participantOverlayInfo}
      stbOverlayInfo={streamInfo.stbOverlayInfo}
      prevStbOverlayInfo={prevStreamInfo.stbOverlayInfo}
      bibleDisplayInfo={streamInfo.bibleDisplayInfo}
      prevBibleDisplayInfo={prevStreamInfo.bibleDisplayInfo}
      qrCodeOverlayInfo={streamInfo.qrCodeOverlayInfo}
      prevQrCodeOverlayInfo={prevStreamInfo.qrCodeOverlayInfo}
      imageOverlayInfo={streamInfo.imageOverlayInfo}
      prevImageOverlayInfo={prevStreamInfo.imageOverlayInfo}
      formattedTextDisplayInfo={streamInfo.formattedTextDisplayInfo}
      prevFormattedTextDisplayInfo={prevStreamInfo.formattedTextDisplayInfo}
      boardPostStreamInfo={streamInfo.boardPostStreamInfo}
      prevBoardPostStreamInfo={prevStreamInfo.boardPostStreamInfo}
      shouldAnimate
      width={100}
      time={streamInfo.time}
      prevTime={prevStreamInfo.time}
      timerInfo={streamTimer}
      prevTimerInfo={prevStreamTimer}
      streamItemContentBlocked={streamItemContentBlocked}
      localVideoInput={streamInfo.localVideoInput}
      prevLocalVideoInput={prevStreamInfo.localVideoInput}
      videoPlayback={streamInfo.videoPlayback}
      shouldPlayVideo
      canCaptureLocalVideo
    />
  );
};

export default Stream;
