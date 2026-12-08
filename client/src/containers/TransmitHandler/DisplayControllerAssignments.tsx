import Toggle from "../../components/Toggle/Toggle";
import { useSelector } from "../../hooks";
import { selectControllerProfiles } from "../../store/controllerProfilesSlice";
import type { DisplayOutput } from "../../utils/displayOutputs";
import {
  controllerOwnsOutput,
  getControllersClaimingOutput,
} from "../../utils/controllerProfiles";
import useControllerOutputAssignment from "./useControllerOutputAssignment";

const DisplayControllerAssignments = ({ output }: { output: DisplayOutput }) => {
  const profiles = useSelector(selectControllerProfiles);
  const profilesLoaded = useSelector((state) => state.controllerProfiles?.isLoaded ?? false);
  const { assignOutput, isPending, outputsLoaded, canConfigure } = useControllerOutputAssignment();
  const assignedProfiles = profiles.filter((profile) => controllerOwnsOutput(profile, output.id));
  const activeOwners = getControllersClaimingOutput(profiles, output.id);

  return (
    <section className="mt-3 rounded border border-white/10 bg-black/15 p-2" aria-label={`Controller assignment for ${output.name}`}>
      <h3 className="text-xs font-semibold text-gray-100">Controlled by</h3>
      {!profilesLoaded && (
        <p className="mt-1 text-[11px] text-gray-400" role="status">Loading controller assignments...</p>
      )}
      {assignedProfiles.length === 0 && profilesLoaded && (
        <p className="mt-1 text-[11px] text-amber-200">Unassigned. This display will not appear in a controller.</p>
      )}
      {activeOwners.length > 1 && (
        <p className="mt-1 text-[11px] text-cyan-200">
          Also driven by {activeOwners.map((profile) => profile.name).join(", ")}.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
        {profiles.map((profile) => {
          const assigned = controllerOwnsOutput(profile, output.id);
          const disabled = !canConfigure || !profilesLoaded || !outputsLoaded || !output.enabled || isPending(profile.id, output.id);
          return (
            <Toggle
              key={profile.id}
              label={`${profile.name}${profile.enabled ? "" : " (disabled)"}`}
              labelClassName="text-xs"
              value={assigned}
              disabled={disabled}
              aria-label={`${profile.name}${profile.enabled ? "" : " (disabled)"} controls ${output.name}`}
              onChange={(value) => void assignOutput(profile.id, output.id, value)}
            />
          );
        })}
      </div>
      {profiles.some((profile) => isPending(profile.id, output.id)) && (
        <p className="mt-1 text-[11px] text-gray-400" role="status">Saving assignment...</p>
      )}
      {!output.enabled && (
        <p className="mt-1 text-[11px] text-gray-400">Enable this display to change its controller assignments.</p>
      )}
    </section>
  );
};

export default DisplayControllerAssignments;
