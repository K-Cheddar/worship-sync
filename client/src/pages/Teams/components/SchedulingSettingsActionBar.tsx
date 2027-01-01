import Button from "../../../components/Button/Button";

type SchedulingSettingsActionBarProps = {
  isDirty: boolean;
  isSaving: boolean;
  mutationsDisabled: boolean;
  canSave: boolean;
  canDiscard: boolean;
  successMessage: string;
  errorMessage: string;
  timingValidationError: string;
  onSave: () => void;
  onDiscard: () => void;
  onReload: () => void;
};

const SchedulingSettingsActionBar = ({
  isDirty,
  isSaving,
  mutationsDisabled,
  canSave,
  canDiscard,
  successMessage,
  errorMessage,
  timingValidationError,
  onSave,
  onDiscard,
  onReload,
}: SchedulingSettingsActionBarProps) => {
  if (!isDirty && !isSaving && !successMessage && !errorMessage) return null;

  return (
    <div className="sticky bottom-[var(--teams-bottom-navigation-height,0px)] z-20 -mx-3 mt-4 border-t border-gray-700 bg-gray-950/95 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(0,0,0,0.24)] backdrop-blur sm:static sm:mx-0 sm:bg-transparent sm:px-0 sm:pb-0 sm:shadow-none sm:backdrop-blur-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <p aria-live="polite" className="text-sm font-medium text-gray-200">
            {isSaving ? "Saving changes…" : isDirty ? "Unsaved changes" : successMessage || ""}
          </p>
          {isDirty ? <p className="mt-1 text-xs text-gray-400">Discarding these settings will not undo separately confirmed activation or authorization changes.</p> : null}
          {errorMessage ? (
            <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-sm text-red-300">
              <span>{errorMessage}</span>
              {/changed in another session|revision conflict/i.test(errorMessage) ? (
                <Button variant="tertiary" onClick={onReload} disabled={mutationsDisabled}>Reload saved settings</Button>
              ) : null}
            </div>
          ) : null}
        </div>
        {isDirty && canDiscard ? (
          <Button variant="secondary" onClick={onDiscard} disabled={mutationsDisabled}>Discard changes</Button>
        ) : null}
        {isDirty && canSave ? (
          <Button variant="primary" onClick={onSave} isLoading={isSaving}
            disabled={mutationsDisabled || Boolean(timingValidationError)}>
            Save changes
          </Button>
        ) : null}
        {timingValidationError && isDirty ? <p className="basis-full text-xs text-amber-200">{timingValidationError}</p> : null}
      </div>
    </div>
  );
};

export default SchedulingSettingsActionBar;
