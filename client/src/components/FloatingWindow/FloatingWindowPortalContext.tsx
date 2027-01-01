import { createContext, useContext } from "react";

type OverlayPortalContextValue = {
  container: HTMLElement | null;
  safeAreaBounded: boolean;
};

const OverlayPortalContext = createContext<OverlayPortalContextValue>({
  container: null,
  safeAreaBounded: false,
});

export const OverlayPortalProvider = ({
  container,
  safeAreaBounded = false,
  children,
}: {
  container: HTMLElement | null;
  safeAreaBounded?: boolean;
  children: React.ReactNode;
}) => (
  <OverlayPortalContext.Provider value={{ container, safeAreaBounded }}>
    {children}
  </OverlayPortalContext.Provider>
);

/** Returns the nearest owner-aware overlay host, or null for normal app UI. */
export const useOverlayPortalContainer = () =>
  useContext(OverlayPortalContext).container;

/** Whether the nearest overlay owner already applies safe viewport boundaries. */
export const useOverlaySafeAreaBoundary = () =>
  useContext(OverlayPortalContext).safeAreaBounded;

