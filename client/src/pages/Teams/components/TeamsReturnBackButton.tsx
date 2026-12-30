import { ArrowLeft } from "lucide-react";
import Button from "../../../components/Button/Button";
import type { TeamsReturnTo } from "../teamsReturnNavigation";

type TeamsReturnBackButtonProps = {
  returnTo: TeamsReturnTo;
  onClick: () => void;
  disabled?: boolean;
  iconOnlyOnMobile?: boolean;
};

const TeamsReturnBackButton = ({ returnTo, onClick, disabled, iconOnlyOnMobile = false }: TeamsReturnBackButtonProps) => (
  <Button
    type="button"
    variant="tertiary"
    svg={ArrowLeft}
    iconSize="sm"
    padding="px-2 py-1"
    className={`shrink-0 text-xs ${iconOnlyOnMobile ? "schedule-toolbar-icon-target" : ""}`}
    onClick={onClick}
    disabled={disabled}
    aria-label={iconOnlyOnMobile ? `Back to ${returnTo.label}` : undefined}
  >
    {iconOnlyOnMobile ? <span className="hidden md:inline">{returnTo.label}</span> : returnTo.label}
  </Button>
);

export default TeamsReturnBackButton;
