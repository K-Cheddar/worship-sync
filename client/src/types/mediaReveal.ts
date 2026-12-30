export type ViewMediaInFolderReference =
  | { kind: "local-asset"; assetId: string }
  | { kind: "cached-media"; sourceUrl: string };

export type ViewMediaInFolderResult =
  | { status: "revealed" }
  | { status: "unavailable" }
  | { status: "unsupported" }
  | { status: "failed" };
