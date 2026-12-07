/** Route native system back through the existing overlay Escape handlers first. */
export const dispatchNativeBackAsEscape = (): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  (document.activeElement ?? document).dispatchEvent(event);
  return event;
};
