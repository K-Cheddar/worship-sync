import Button from "../../../components/Button/Button";
import type { SchedulingAutomationResponse } from "../../../api/auth";

type ChurchSchedulingPreparationControlsProps = {
  defaults: SchedulingAutomationResponse["defaults"];
  disabled: boolean;
  formCreationSaving: boolean;
  draftPreparationSaving: boolean;
  onFormCreationChange: () => void;
  onDraftPreparationChange: () => void;
};

const ChurchSchedulingPreparationControls = ({
  defaults,
  disabled,
  formCreationSaving,
  draftPreparationSaving,
  onFormCreationChange,
  onDraftPreparationChange,
}: ChurchSchedulingPreparationControlsProps) => (
  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
    <div className="flex flex-col justify-between gap-3 rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3 sm:flex-row sm:items-center">
      <div>
        <h3 className="font-semibold text-gray-100">Automatic availability form creation</h3>
        <p className="mt-1 text-sm text-gray-300">
          {defaults.availabilityFormCreationEnabled
            ? "Eligible cycles can create forms and private response links. No message is sent by this setting."
            : "Off. Existing forms remain available, and new forms are not created automatically."}
        </p>
      </div>
      <Button variant={defaults.availabilityFormCreationEnabled ? "tertiary" : "primary"}
        onClick={onFormCreationChange} isLoading={formCreationSaving} disabled={disabled}>
        {defaults.availabilityFormCreationEnabled ? "Disable form creation" : "Enable form creation"}
      </Button>
    </div>

    <div className="flex flex-col justify-between gap-3 rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3 sm:flex-row sm:items-center">
      <div>
        <h3 className="font-semibold text-gray-100">Automatic draft preparation</h3>
        <p className="mt-1 text-sm text-gray-300">
          {defaults.automaticDraftPreparationEnabled
            ? "Enabled for future eligible cycles. Existing assignments stay in place; leaders still review and publish every schedule."
            : "Off. Availability collection and manual Auto-fill continue independently."}
        </p>
        <p className="mt-1 text-xs text-gray-400">Uses the preparation date and church timezone. Email delivery is separate.</p>
      </div>
      <Button variant={defaults.automaticDraftPreparationEnabled ? "tertiary" : "primary"}
        onClick={onDraftPreparationChange} isLoading={draftPreparationSaving}
        disabled={disabled || !defaults.availabilityAutomationEnabled}>
        {defaults.automaticDraftPreparationEnabled ? "Disable draft preparation" : "Enable draft preparation"}
      </Button>
    </div>
  </div>
);

export default ChurchSchedulingPreparationControls;
