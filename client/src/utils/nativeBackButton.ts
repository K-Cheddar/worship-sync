/** Route native system back through the existing overlay Escape handlers first. */
let nativeBackEscapeDispatchPending = false;

export const dispatchNativeBackAsEscape = (): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });

  // Capacitor invokes every registered backButton listener for one hardware press.
  // React may not commit the first overlay close before the next listener runs, so
  // dispatch only one Escape in this event turn and mark later listeners consumed.
  if (nativeBackEscapeDispatchPending) {
    event.preventDefault();
    return event;
  }
  nativeBackEscapeDispatchPending = true;
  queueMicrotask(() => { nativeBackEscapeDispatchPending = false; });

  (document.activeElement ?? document).dispatchEvent(event);
  return event;
};
