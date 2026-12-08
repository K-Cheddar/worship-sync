// Only this stable code authorizes the client to refresh CSRF and retry.
export const serializeAuthError = (error, details) => ({
  success: false,
  ...details,
  ...(["AUTH_CSRF_MISMATCH", "AUTHORIZATION_UNAVAILABLE", "AUTHORIZATION_DENIED", "AUTHENTICATION_REQUIRED"]
    .includes(error?.code)
    ? { code: error.code }
    : {}),
});
