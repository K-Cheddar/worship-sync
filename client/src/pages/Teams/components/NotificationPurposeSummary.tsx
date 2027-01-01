export type NotificationChannel = "off" | "email" | "sms" | "both";

const channelLabel = (channel: NotificationChannel) => channel === "email" ? "Email"
  : channel === "sms" ? "Text message"
    : channel === "both" ? "Email and text messages" : "Off";

const NotificationPurposeSummary = ({
  purpose,
  channel,
  channelSource,
  timing,
  deliveryChecks,
  purposeStatus,
  channelUnsaved = false,
  timingUnsaved = false,
}: {
  purpose: string;
  channel: NotificationChannel;
  channelSource: string;
  timing: string;
  deliveryChecks: string;
  purposeStatus: string;
  channelUnsaved?: boolean;
  timingUnsaved?: boolean;
}) => (
  <div className="mt-2 space-y-1 rounded-md bg-gray-900/60 px-3 py-2 text-xs text-gray-300">
    <p><span className="font-medium text-gray-100">{purposeStatus}</span> · Configured channel: {channelLabel(channel)} ({channelSource}){channelUnsaved ? " · unsaved" : " · saved"}.</p>
    <p>Timing: {timing}{timingUnsaved ? " · unsaved" : ""}.</p>
    <p>Delivery checks: {deliveryChecks}</p>
    {channel === "off" && purposeStatus.toLowerCase().includes("enabled") ? (
      <p>No message is sent until a delivery channel is configured.</p>
    ) : null}
    {purposeStatus.toLowerCase().includes("disabled") && channel !== "off" ? (
      <p>The configured channel preference stays saved and will apply if this purpose is enabled again.</p>
    ) : null}
  </div>
);

export default NotificationPurposeSummary;
