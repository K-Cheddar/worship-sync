import type { ContentRecoveryReason } from "./contentDatabaseRecovery";

export const getContentDatabaseRecoveryAction = (reason?: ContentRecoveryReason) => {
  if (reason === "multiple-contexts" || reason === "single-context-prerequisite") {
    return "Save your work and close other WorshipSync windows sharing this storage, then try again.";
  }
  if (reason === "recovery-disabled-after-deferral") {
    return "Return to normal startup and try again.";
  }
  if (reason === "network-or-authentication") {
    return "Check your connection and sign in again if asked, then try again.";
  }
  if (reason === "local-revisions-not-acknowledged") {
    return "Some changes may not have reached the server. Check your connection and try again; contact support before clearing saved content.";
  }
  if (reason === "revision-content-unavailable") {
    return "Contact support before clearing saved content on this device.";
  }
  return "Try again or contact support before clearing saved content on this device.";
};
