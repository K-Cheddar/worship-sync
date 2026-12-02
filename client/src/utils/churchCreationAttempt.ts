const STORAGE_KEY = "worshipsync:church-creation-attempts";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RETAINED_ATTEMPTS = 10;
const memoryAttempts = new Map<string, string>();
let currentOwnerKey: string | undefined;

const createUuid = () => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
};

// This is only a client-side storage partition key. The server authorizes every
// attempt using the verified Firebase UID and its durable provisioning record.
const ownerKeyFor = (uid: string, email: string) => {
  const identity = `${uid.trim()}\u0000${email.trim().toLowerCase()}`;
  let hash = 2166136261;
  for (let index = 0; index < identity.length; index += 1) {
    hash = Math.imul(hash ^ identity.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

const readAttempts = () => {
  try {
    const parsed = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([key, value]) =>
        /^[0-9a-f]{8}$/.test(key) && typeof value === "string" && UUID_PATTERN.test(value),
      ),
    ) as Record<string, string>;
  } catch {
    return {};
  }
};

/** Keep a request identity across retries while isolating different auth accounts. */
export function getOrCreateChurchCreationAttemptId(uid = "anonymous", email = "") {
  const ownerKey = ownerKeyFor(uid, email);
  currentOwnerKey = ownerKey;
  const stored = readAttempts();
  const existing = stored[ownerKey] || memoryAttempts.get(ownerKey);
  if (existing) {
    memoryAttempts.set(ownerKey, existing);
    return existing;
  }

  const attemptId = createUuid();
  memoryAttempts.set(ownerKey, attemptId);
  const next = { ...stored, [ownerKey]: attemptId };
  const retained = Object.fromEntries(Object.entries(next).slice(-MAX_RETAINED_ATTEMPTS));
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(retained));
  } catch {
    // The in-memory identity still keeps retries stable in this session.
  }
  return attemptId;
}

/** Clear the completed attempt, or the active form's attempt when abandoned. */
export function clearChurchCreationAttemptId(uid?: string, email = "") {
  const ownerKey = uid ? ownerKeyFor(uid, email) : currentOwnerKey;
  if (!ownerKey) return;
  memoryAttempts.delete(ownerKey);
  if (currentOwnerKey === ownerKey) currentOwnerKey = undefined;
  const stored = readAttempts();
  delete stored[ownerKey];
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage can be unavailable in embedded/private contexts.
  }
}
