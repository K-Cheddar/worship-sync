const STORAGE_KEY = "worshipsync:church-creation-attempt-id";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let memoryAttemptId: string | undefined;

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

/** Keep the same request identity across retries, auth recreation, and reloads. */
export function getOrCreateChurchCreationAttemptId() {
  try {
    const existing = globalThis.localStorage.getItem(STORAGE_KEY);
    if (existing && UUID_PATTERN.test(existing)) {
      memoryAttemptId = existing;
      return existing;
    }
  } catch {
    // Keep the request identity in memory when embedded storage is unavailable.
  }

  if (memoryAttemptId) return memoryAttemptId;

  memoryAttemptId = createUuid();
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, memoryAttemptId);
  } catch {
    // The in-memory value still makes retries in this session idempotent.
  }
  return memoryAttemptId;
}

export function clearChurchCreationAttemptId() {
  memoryAttemptId = undefined;
  try {
    globalThis.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable in embedded/private contexts.
  }
}
