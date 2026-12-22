import Select from "../../../components/Select/Select";
import type { TeamRecord } from "../../../api/authTypes";

type TeamOwnershipFieldProps = {
  teams: TeamRecord[];
  value: string;
  onChange: (teamId: string) => void;
  disabled?: boolean;
};

const TeamOwnershipField = ({ teams, value, onChange, disabled = false }: TeamOwnershipFieldProps) => (
  <Select
    label="Team"
    value={value}
    onChange={onChange}
    disabled={disabled}
    placeholder={teams.length ? "Select a team" : "No teams available"}
    selectClassName="w-full justify-between"
    options={teams.map((team) => ({ value: team.teamId, label: team.name, textValue: team.name }))}
  />
);

export default TeamOwnershipField;
