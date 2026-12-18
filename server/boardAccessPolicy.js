/**
 * Board permissions are a small compatibility bridge, not the future generic
 * permission evaluator. Keep inherited access additive while allowing a human
 * membership to receive board moderation independently.
 */
export const effectiveBoardAccess = (principal) => {
  if (!principal || typeof principal !== "object") {
    return { moderate: false, administer: false };
  }

  const sessionKind = principal.sessionKind;
  const controllerAccess =
    principal.controllerAccess ?? principal.appAccess ?? principal.access;

  if (sessionKind === "workstation") {
    const eligible = controllerAccess === "full";
    return { moderate: eligible, administer: eligible };
  }

  if (sessionKind !== "human") {
    return { moderate: false, administer: false };
  }

  const inherited = principal.role === "admin" || controllerAccess === "full";
  return {
    moderate: inherited || principal.permissions?.boards?.moderate === true,
    administer: inherited,
  };
};

