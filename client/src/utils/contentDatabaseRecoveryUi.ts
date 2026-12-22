import type { ContentRecoveryReason } from "./contentDatabaseRecovery";

export type ContentDatabaseRecoveryCopy = {
  title: string;
  message: string;
  actionLabel?: string;
  confirmation?: {
    title: string;
    message: string;
    safetyMessage: string;
    confirmLabel: string;
  };
};

type ContentDatabaseRecoveryCopyOptions = {
  terminalRecoveryFailure?: boolean;
  recoveryEnabled?: boolean;
};

const sameStorageSafetyMessage =
  "Save any unfinished work and close any other open WorshipSync tabs or windows before continuing.";

const retryConfirmation = (
  title: string,
  message: string,
  confirmLabel: string,
): ContentDatabaseRecoveryCopy["confirmation"] => ({
  title,
  message,
  safetyMessage: sameStorageSafetyMessage,
  confirmLabel,
});

export const getContentDatabaseRecoveryCopy = (
  reason?: ContentRecoveryReason,
  {
    terminalRecoveryFailure = false,
    recoveryEnabled = false,
  }: ContentDatabaseRecoveryCopyOptions = {},
): ContentDatabaseRecoveryCopy => {
  if (
    reason === "multiple-contexts" ||
    reason === "single-context-prerequisite" ||
    reason === "local-database-changed"
  ) {
    return {
      title: "Sync paused",
      message: "WorshipSync needs to fix an issue on this device before your changes can sync.",
      actionLabel: "Fix sync",
      confirmation: retryConfirmation(
        "Fix synchronization",
        "WorshipSync needs to repair how content is stored on this device.",
        "Fix and restart",
      ),
    };
  }

  if (reason === "network-or-authentication") {
    return {
      title: "Sync paused",
      message: "WorshipSync can't reach the server. Reconnect to the internet and sign in if asked, then try again.",
      actionLabel: "Try again",
      confirmation: retryConfirmation(
        "Try sync again",
        "Reconnect to the internet and sign in if asked before continuing.",
        "Try again",
      ),
    };
  }

  if (reason === "server-access-denied") {
    return {
      title: "Sync paused",
      message: "The server denied access to your church's shared content. Check your account's content access or contact your church administrator. Saved content on this device is unchanged.",
      actionLabel: "Try again",
      confirmation: retryConfirmation(
        "Try sync again",
        "After your access is restored, WorshipSync will try to restore synchronization again.",
        "Try again",
      ),
    };
  }

  if (reason === "local-revisions-not-acknowledged") {
    return {
      title: "Sync paused",
      message: "Some changes haven't synced yet. Keep this window open and reconnect before trying again. Contact support before clearing saved content on this device.",
      actionLabel: "Try again",
      confirmation: retryConfirmation(
        "Try sync again",
        "Keep this window open while WorshipSync checks for changes that haven't synced yet.",
        "Try again",
      ),
    };
  }

  if (reason === "recovery-disabled-after-deferral") {
    if (recoveryEnabled) {
      return {
        title: "Sync paused",
        message: "Sync is still paused on this device. Try again to restore it.",
        actionLabel: "Try again",
        confirmation: retryConfirmation(
          "Try sync again",
          "WorshipSync will try to restore sync on this device.",
          "Try again",
        ),
      };
    }
    return {
      title: "Sync paused",
      message: "WorshipSync can't sync changes here. Close this screen and reopen WorshipSync normally to try again.",
    };
  }

  if (reason === "recovery-state-changed") {
    return {
      title: "Sync status changed",
      message: "The saved recovery state changed while you were preparing to retry. Save unfinished work, then refresh WorshipSync to load the current saved database. Contact support before clearing local content if changes are still waiting to sync.",
    };
  }

  if (
    reason === "replacement-missing-after-cutover" ||
    reason === "recovery-unsupported" ||
    terminalRecoveryFailure
  ) {
    return {
      title: "Sync paused",
      message: "WorshipSync couldn't confirm saved content on this device. Contact support before clearing saved content.",
    };
  }

  if (reason === "revision-content-unavailable") {
    return {
      title: "Sync paused",
      message: "WorshipSync couldn't verify all saved content on this device. Try again or contact support before clearing it.",
      actionLabel: "Try again",
      confirmation: retryConfirmation(
        "Try sync again",
        "WorshipSync will check whether this device can sync again.",
        "Try again",
      ),
    };
  }

  return {
    title: "Sync paused",
    message: "WorshipSync couldn't verify saved content on this device. Try again or contact support before clearing it.",
    actionLabel: "Try again",
    confirmation: retryConfirmation(
      "Try sync again",
      "WorshipSync will check whether this device can sync again.",
      "Try again",
    ),
  };
};

export const contentDatabaseRecoverySafetyMessage = sameStorageSafetyMessage;

export const retainedContentDatabaseCleanupConfirmationMessage =
  "WorshipSync can remove an older saved copy from this device. Save any unfinished work and close any other open WorshipSync tabs or windows before continuing. Remove the older copy? Cancel keeps it.";
