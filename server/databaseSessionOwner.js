const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
};

export const getDatabaseSessionOwnerKey = (bootstrap) => {
  if (!bootstrap?.authenticated) return "";
  return JSON.stringify(canonicalize([
    bootstrap.churchId || "",
    bootstrap.user?.uid || "anonymous",
    String(bootstrap.database || "").toLowerCase(),
    bootstrap.sessionKind || "",
    bootstrap.device?.deviceId || "",
    bootstrap.sessionKind === "workstation"
      ? bootstrap.device?.operatorName || ""
      : "",
    bootstrap.controllerAccess ?? bootstrap.appAccess ?? "",
    bootstrap.role || "",
    bootstrap.permissions || {},
  ]));
};
