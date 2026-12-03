import type {
  MemberPermissions,
  ControllerAccess,
  ServicesPermission,
  TeamsPermission,
} from "../../api/authTypes";

export type Member = {
  membershipId: string;
  userId: string;
  role: string;
  controllerAccess?: string;
  appAccess: string;
  permissions?: MemberPermissions;
  accessRevision?: string;
  user?: {
    uid: string;
    email: string;
    primaryEmail?: string;
    displayName?: string;
    linkedMethods?: string[];
  } | null;
};

export type HumanDevice = {
  deviceId: string;
  label: string;
  platformType?: string | null;
  status?: string | null;
  createdAt?: string | null;
  revokedAt?: string | null;
  lastSeenAt?: string | null;
  user?: {
    uid: string;
    email: string;
    displayName?: string;
  } | null;
};

export type WorkstationDevice = {
  deviceId: string;
  label: string;
  appAccess: string;
  /** Booth grant: edit current service, view serving, assign mics. */
  serviceWorkspaceAccess?: boolean;
  status?: string | null;
  createdAt?: string | null;
  lastSeenAt?: string | null;
  lastOperatorName?: string | null;
  revokedAt?: string | null;
};

export type DisplayDevice = {
  deviceId: string;
  label: string;
  surfaceType: string;
  status?: string | null;
  createdAt?: string | null;
  lastSeenAt?: string | null;
  revokedAt?: string | null;
};

export type MemberAccessOption = ControllerAccess;

export type InviteAccessOption = ControllerAccess;

export type InviteAccessDraft = {
  role: "admin" | "member";
  controllerAccess: ControllerAccess;
  teamsAccess: TeamsPermission;
  servicesAccess: ServicesPermission;
  boardModeration: boolean;
  teamScopeIds: string[];
  basePermissions?: MemberPermissions;
};

export type AccessSheetTarget =
  | { kind: "member"; member: Member }
  | { kind: "invite-draft" }
  | { kind: "invite"; invite: InviteRecord };

export type InviteRecord = {
  inviteId: string;
  email: string;
  role: string;
  controllerAccess?: string;
  appAccess: string;
  permissions?: MemberPermissions;
  status: string;
  createdAt?: string;
  lastSentAt?: string;
  expiresAt?: string;
};

export type AccountDestructiveConfirm =
  | {
      kind: "makeAdmin";
      membershipId: string;
      memberLabel: string;
      targetUserId: string;
    }
  | {
      kind: "removeAdmin";
      membershipId: string;
      memberLabel: string;
      targetUserId: string;
    }
  | {
      kind: "removeMember";
      membershipId: string;
      memberLabel: string;
      targetUserId: string;
    }
  | {
      kind: "revokeWorkstation";
      device: WorkstationDevice;
    }
  | {
      kind: "revokeDisplay";
      device: DisplayDevice;
    }
  | {
      kind: "revokeTrusted";
      device: HumanDevice;
    }
  | {
      kind: "revokeInvite";
      invite: InviteRecord;
    }
  | {
      kind: "removeExpiredInvite";
      invite: InviteRecord;
    };
