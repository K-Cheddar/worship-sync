import { useCallback, useState } from "react";
import type { MouseEvent as ReactMouseEvent, RefObject } from "react";
import { sidePanelInteractionShouldRemainOpen } from "../../utils/sidePanelDismiss";
import {
  type ControllerPanelSide,
  toggleControllerPanel,
} from "../../utils/controllerPanelLayout";

type PanelRefs = Partial<
  Record<ControllerPanelSide, RefObject<HTMLElement | null>>
>;

export const useControllerPanelNavigation = () => {
  const [activePanel, setActivePanel] = useState<ControllerPanelSide | null>(
    null,
  );

  const togglePanel = useCallback((panel: ControllerPanelSide) => {
    setActivePanel((current) => toggleControllerPanel(current, panel));
  }, []);

  const handleRootClick = useCallback(
    (event: ReactMouseEvent, panelRefs: PanelRefs) => {
      if (!activePanel) return;
      const activePanelRef = panelRefs[activePanel];
      if (
        activePanelRef &&
        !sidePanelInteractionShouldRemainOpen(activePanelRef, event)
      ) {
        setActivePanel(null);
      }
    },
    [activePanel],
  );

  return { activePanel, setActivePanel, togglePanel, handleRootClick };
};
