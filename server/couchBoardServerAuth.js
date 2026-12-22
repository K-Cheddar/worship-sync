export const buildBoardServerHeaders = ({
  authMode,
  legacyUser,
  legacyPassword,
  provisionerUser,
  provisionerPassword,
  contentType = "application/json",
} = {}) => {
  const scoped = authMode === "scoped";
  const username = scoped ? provisionerUser : legacyUser;
  const password = scoped ? provisionerPassword : legacyPassword;
  if (!username || !password) {
    const error = new Error(
      scoped
        ? "Scoped board operations require server-only CouchDB provisioner credentials."
        : "Legacy board operations require CouchDB credentials.",
    );
    error.code = "COUCHDB_BOARD_SERVER_CREDENTIALS_MISSING";
    throw error;
  }

  return {
    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
    "Content-Type": contentType,
  };
};
