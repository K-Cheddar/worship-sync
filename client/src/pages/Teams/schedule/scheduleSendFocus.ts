export type CloseAutoFocusEvent = { preventDefault: () => void };

export const captureScheduleSendFocusTarget = (): HTMLElement | null => {
  if (typeof document === "undefined" || typeof HTMLElement === "undefined") return null;
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
};

export const restoreScheduleSendFocus = (
  event: CloseAutoFocusEvent,
  returnTarget: HTMLElement | null,
  fallback?: () => HTMLElement | null,
) => {
  const target = returnTarget?.isConnected ? returnTarget : fallback?.();
  if (!target?.isConnected) return;
  event.preventDefault();
  target.focus();
};
