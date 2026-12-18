import { createHash } from "node:crypto";

export const AUTHORIZATION_VERIFICATION_COLLECTION = "authorizationVerificationRecords";

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
};

export const authorizationVerificationRecordId = (churchId, membershipId) =>
  `authz_verify_${hash(`${churchId}\0${membershipId}`).slice(0, 40)}`;

export const authorizationGrantFingerprint = (grants) =>
  hash(JSON.stringify(stableValue(Array.isArray(grants) ? grants : [])));
