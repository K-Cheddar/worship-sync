/** Run delayed work only while its controller window still owns the lifecycle. */
export const scheduleOwnedWindowRestoration = <T>(
  owner: T,
  isCurrentOwner: (owner: T) => boolean,
  isShuttingDown: () => boolean,
  restore: (owner: T) => void,
  delayMs = 500,
): (() => void) => {
  let active = true;
  const timer = setTimeout(() => {
    if (!active || isShuttingDown() || !isCurrentOwner(owner)) return;
    restore(owner);
  }, delayMs);
  return () => {
    active = false;
    clearTimeout(timer);
  };
};
