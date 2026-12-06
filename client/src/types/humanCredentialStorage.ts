export type HumanCredentialReadResult =
  | { status: "present"; credential: string }
  | { status: "missing" }
  | { status: "invalid" }
  | { status: "unavailable"; reason: "encryption" | "filesystem" | "store" };

export type HumanCredentialSnapshot = {
  revision: number;
  result: HumanCredentialReadResult;
};

export type HumanCredentialWriteResult =
  | { status: "saved"; revision: number }
  | { status: "stale"; revision: number };
