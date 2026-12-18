const safeString = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** Returns review rows without invitation tokens, email addresses, or other PII. */
export const summarizePendingAdminInvites = (invites) =>
  (Array.isArray(invites) ? invites : [])
    .filter((invite) => invite?.role === "admin" && invite?.status === "pending")
    .map((invite) => {
      const roleSelectionEvidence =
        invite.roleSelectionEvidence === "explicit" ? "explicit" : "unknown";
      return {
        churchId: safeString(invite.churchId),
        inviteId: safeString(invite.inviteId),
        createdAt: safeString(invite.createdAt),
        expiresAt: safeString(invite.expiresAt),
        createdByUid: safeString(invite.createdByUid),
        status: "pending",
        role: "admin",
        roleSelectionEvidence,
        reviewRequired: true,
        reviewReason: roleSelectionEvidence === "explicit"
          ? "Confirm this administrative invitation is still required."
          : "Role selection is not recorded; confirm the invitation was intentional.",
      };
    })
    .sort((left, right) =>
      String(left.churchId || "").localeCompare(String(right.churchId || "")) ||
      String(left.createdAt || "").localeCompare(String(right.createdAt || "")) ||
      String(left.inviteId || "").localeCompare(String(right.inviteId || "")),
    );
