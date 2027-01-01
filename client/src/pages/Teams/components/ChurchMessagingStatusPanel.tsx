import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Button from "../../../components/Button/Button";
import { getChurchMessagingStatus, type ChurchMessagingStatusResponse } from "../../../api/auth";

type MessagingStatus = ChurchMessagingStatusResponse["messaging"];

const statusLabels: Record<MessagingStatus["setupStatus"], string> = {
  not_configured: "Not set up",
  setup_pending: "Provider verification needed",
  registration_pending: "Registration pending",
  needs_attention: "Needs attention",
  ready: "Ready",
  disabled: "Manual texting is off",
};

const registrationLabels: Record<MessagingStatus["registrationStatus"], string> = {
  not_configured: "Not started",
  pending: "Pending",
  approved: "Approved",
  blocked: "Blocked",
};

const ChurchMessagingStatusPanel = ({ churchId }: { churchId: string }) => {
  const [messaging, setMessaging] = useState<MessagingStatus | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setMessaging(null);
    getChurchMessagingStatus(churchId)
      .then((response) => {
        if (active) setMessaging(response.messaging);
      })
      .catch(() => {
        if (active) setError("Text message setup could not be loaded. Try again.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [churchId, refreshVersion]);

  const refresh = () => setRefreshVersion((version) => version + 1);

  return (
    <section
      aria-labelledby="church-messaging-status-title"
      aria-busy={loading}
      className="w-full rounded-lg border border-gray-700 bg-gray-900/70 px-3 py-3 sm:px-4"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="church-messaging-status-title" className="text-base font-semibold text-gray-100">
            Church text message setup
          </h2>
          <p className="mt-1 text-sm text-gray-300">
            Provider setup, manual texting, and automatic schedule texts have separate safeguards.
          </p>
        </div>
        <Button variant="tertiary" onClick={refresh} isLoading={loading} disabled={loading}>
          Refresh status
        </Button>
      </div>

      {loading ? (
        <p className="mt-3 text-sm text-gray-300" role="status">Loading text message setup...</p>
      ) : error ? (
        <div className="mt-3 flex flex-wrap items-center gap-2" role="alert">
          <p className="text-sm text-amber-200">{error}</p>
          <Button variant="textLink" onClick={refresh}>Try again</Button>
        </div>
      ) : messaging ? (
        <div className="mt-3 grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <p className="font-medium text-gray-100" role="status">{statusLabels[messaging.setupStatus]}</p>
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <div>
                <dt className="inline text-gray-400">Registration: </dt>
                <dd className="inline text-gray-200">{registrationLabels[messaging.registrationStatus]}</dd>
              </div>
              <div>
                <dt className="inline text-gray-400">Provider verification: </dt>
                <dd className="inline text-gray-200">
                  {messaging.configurationVerificationStatus === "verified" ? "Verified" : "Needed"}
                </dd>
              </div>
              <div>
                <dt className="inline text-gray-400">Manual texts: </dt>
                <dd className="inline text-gray-200">
                  {messaging.manualSmsAvailable
                    ? "Available"
                    : messaging.providerReady ? "Off" : "Unavailable until setup is complete"}
                </dd>
              </div>
              <div>
                <dt className="inline text-gray-400">Automatic schedule texts: </dt>
                <dd className="inline text-gray-200">
                  {messaging.automaticSmsAvailable
                    ? "Server and church authorization ready"
                    : !messaging.automaticSmsAuthorized
                      ? "Not authorized"
                      : !messaging.providerReady
                        ? "Unavailable until setup is complete"
                        : "Server gate is off"}
                </dd>
              </div>
              {messaging.senderPhoneNumber ? (
                <div>
                  <dt className="inline text-gray-400">Sending number: </dt>
                  <dd className="inline text-gray-200">{messaging.senderPhoneNumber}</dd>
                </div>
              ) : null}
            </dl>
            {messaging.problems.length ? (
              <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-amber-200">
                {messaging.problems.map((problem) => <li key={problem}>{problem}</li>)}
              </ul>
            ) : null}
            {messaging.automaticSmsAuthorized && messaging.automaticSmsReadinessMessage ? (
              <p className="mt-2 text-sm text-amber-200">{messaging.automaticSmsReadinessMessage}</p>
            ) : null}
            <p className="mt-2 text-xs text-gray-400">
              Automatic text purposes must be selected separately, and each volunteer needs current text consent. STOP and HELP replies are handled by the messaging provider.
            </p>
          </div>
          <nav aria-label="Text message setup links" className="flex flex-wrap items-start gap-x-4 gap-y-2 text-sm">
            <Link className="font-medium text-cyan-300 underline" to="/teams-and-services/schedules">
              Automatic text settings
            </Link>
            <Link className="font-medium text-cyan-300 underline" to="/teams-and-services/members">
              Member text consent
            </Link>
          </nav>
        </div>
      ) : null}
    </section>
  );
};

export default ChurchMessagingStatusPanel;
