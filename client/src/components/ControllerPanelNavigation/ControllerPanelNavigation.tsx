import { PanelLeftOpen, PanelRightOpen } from "lucide-react";
import Button from "../Button/Button";
import type { ButtonProps } from "../Button/Button";
import type { ControllerPanelSide } from "../../utils/controllerPanelLayout";

export type ControllerPanelNavigationItem = {
  side: ControllerPanelSide;
  label: string;
  panelId: string;
  icon?: NonNullable<ButtonProps["svg"]>;
};

type ControllerPanelNavigationProps = {
  activePanel: ControllerPanelSide | null;
  items: ControllerPanelNavigationItem[];
  onToggle: (side: ControllerPanelSide) => void;
  disabled?: boolean;
};

const defaultIcons = {
  left: PanelLeftOpen,
  right: PanelRightOpen,
};

const ControllerPanelNavigation = ({
  activePanel,
  items,
  onToggle,
  disabled = false,
}: ControllerPanelNavigationProps) => {
  if (items.length === 0) return null;

  return (
    <nav
      aria-label="Controller panels"
      data-controller-panel-navigation
      data-testid="controller-mobile-panel-navigation"
      className="flex h-[44px] shrink-0 items-start gap-1 bg-homepage-canvas px-2 shadow-[inset_0_1px_0_0_#374151] lg:hidden"
    >
      {items.map(({ side, label, panelId, icon }) => {
        const isActive = activePanel === side;
        return (
          <Button
            key={side}
            type="button"
            variant={isActive ? "secondary" : "tertiary"}
            svg={icon ?? defaultIcons[side]}
            iconPosition={side === "left" ? "left" : "right"}
            controlSize="prominent"
            className={`h-[44px] min-h-[44px] min-w-0 flex-1 justify-center px-2 text-sm${disabled ? " opacity-60" : ""}`}
            aria-label={`${isActive ? "Close" : "Open"} ${label} panel`}
            aria-controls={panelId}
            aria-expanded={isActive}
            aria-pressed={isActive}
            disabled={disabled}
            onClick={() => onToggle(side)}
          >
            {label}
          </Button>
        );
      })}
    </nav>
  );
};

export default ControllerPanelNavigation;
