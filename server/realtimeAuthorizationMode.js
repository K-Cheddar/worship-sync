const parseExplicitFlag = (value) => {
  if (value === undefined || value === null || value === "" || value === "false") return false;
  if (value === "true") return true;
  return null;
};

/** Candidate-compatible issuance is explicit and requires production approval. */
export const isHardenedRealtimeAuthorizationEnabled = (environment = process.env) => {
  const requested = parseExplicitFlag(environment.AUTHZ_RTDB_HARDENED_ISSUANCE);
  const approval = parseExplicitFlag(environment.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED);
  if (requested !== true || approval === null) return false;
  if (environment.NODE_ENV === "production") return approval === true;
  return true;
};
