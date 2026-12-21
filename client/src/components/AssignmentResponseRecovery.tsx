import type { AssignmentResponseAttempt } from "../hooks/useMyAssignmentResponses";
import Button from "./Button/Button";

const AssignmentResponseRecovery = ({
  responseAttempts,
  onRetry,
}: {
  responseAttempts: Map<string, AssignmentResponseAttempt>;
  onRetry: (occurrenceId: string, slot: NonNullable<AssignmentResponseAttempt["assignment"]>["slot"]) => Promise<boolean>;
}) => {
  if (responseAttempts.size === 0) return null;

  return (
    <section aria-label="Individual response status" className="rounded-lg border border-amber-700/60 bg-amber-950/25 p-3">
      <h2 className="text-sm font-semibold text-amber-100">Individual response status</h2>
      <ul className="mt-2 space-y-2">
        {[...responseAttempts.entries()].map(([key, attempt]) => {
          const assignment = attempt.assignment;
          const label = assignment?.slot.positionName || "your assignment";
          const service = assignment?.occurrenceName ? ` for ${assignment.occurrenceName}` : "";
          const action = attempt.response === "accepted" ? "acceptance" : "decline";
          const attemptedVerb = attempt.response === "accepted" ? "accept" : "decline";
          const currentResponseLabel = attempt.currentResponse === "accepted" ? "Accepted"
            : attempt.currentResponse === "declined" ? "Declined" : null;
          const pending = attempt.status === "saving" || attempt.status === "checking";
          return (
            <li key={key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p className="min-w-0 text-amber-50">
                {pending
                  ? `Checking your ${action} for ${label}${service}.`
                  : attempt.outcome === "different" && currentResponseLabel
                    ? `Your saved response for ${label}${service} is ${currentResponseLabel}. We did not change it to ${attemptedVerb}.`
                    : `Could not confirm your ${action} for ${label}${service}.`}
              </p>
              {!pending && assignment ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => { void onRetry(assignment.occurrenceId, assignment.slot); }}
                >
                  Refresh response status
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-amber-100/80">Refreshing checks the saved answer without submitting it again.</p>
    </section>
  );
};

export default AssignmentResponseRecovery;
