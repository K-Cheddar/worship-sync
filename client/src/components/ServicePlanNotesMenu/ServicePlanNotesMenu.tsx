import { ChevronLeft, ChevronRight, Eye, RotateCcw } from "lucide-react";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../ui/DropdownMenu";

export type ServicePlanNotesTeamOption = {
  value: string;
  label: string;
};

export const ServicePlanNotesMenuItem = ({
  summary,
  onOpen,
}: {
  summary: string;
  onOpen: () => void;
}) => (
  <DropdownMenuItem
    aria-label={`Notes: ${summary}`}
    onSelect={(event) => {
      event.preventDefault();
      onOpen();
    }}
    className="min-w-0"
  >
    <Eye aria-hidden />
    <span>Notes</span>
    <span
      title={summary}
      className="ml-auto min-w-0 max-w-28 truncate text-xs text-gray-300"
    >
      {summary}
    </span>
    <ChevronRight aria-hidden className="size-4 text-gray-400" />
  </DropdownMenuItem>
);

export const ServicePlanNotesFilterMenuContent = ({
  teamValue,
  teamOptions,
  hideNotes,
  showRoleNotes,
  onTeamChange,
  onHideNotesChange,
  onAllNotes,
  onBack,
  onOpenRoleNotes,
}: {
  teamValue: string;
  teamOptions: ServicePlanNotesTeamOption[];
  hideNotes: boolean;
  showRoleNotes: boolean;
  onTeamChange: (value: string) => void;
  onHideNotesChange: (hide: boolean) => void;
  onAllNotes: () => void;
  onBack: () => void;
  onOpenRoleNotes: () => void;
}) => (
  <>
    <DropdownMenuItem onSelect={(event) => {
      event.preventDefault();
      onBack();
    }}>
      <ChevronLeft aria-hidden className="size-4 text-gray-400" />
      Back
    </DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem onSelect={onAllNotes}>
      <RotateCcw aria-hidden />
      All notes
    </DropdownMenuItem>
    <DropdownMenuCheckboxItem
      checked={hideNotes}
      onCheckedChange={(checked) => onHideNotesChange(Boolean(checked))}
    >
      Hide notes
    </DropdownMenuCheckboxItem>
    {teamOptions.length ? (
      <>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={teamValue}
          onValueChange={onTeamChange}
          aria-label="Filter notes by team"
          className="max-h-52 overflow-y-auto"
        >
          {teamOptions.map((team) => (
            <DropdownMenuRadioItem
              key={team.value}
              value={team.value}
              disabled={hideNotes}
              title={team.label}
              className="whitespace-normal break-words leading-4"
            >
              {team.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </>
    ) : null}
    {showRoleNotes ? (
      <DropdownMenuItem
        disabled={hideNotes}
        onSelect={(event) => {
          event.preventDefault();
          onOpenRoleNotes();
        }}
      >
        Filter by role
        <ChevronRight aria-hidden className="ml-auto size-4 text-gray-400" />
      </DropdownMenuItem>
    ) : null}
  </>
);
