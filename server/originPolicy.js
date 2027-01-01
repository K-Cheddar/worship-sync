/**
 * Normalize HTTP(S) origins while preserving explicitly configured custom
 * native schemes such as Capacitor's `capacitor://` origin.
 */
export const normalizeCorsOrigin = (value) => {
  try {
    const parsed = new URL(value);
    return parsed.origin === "null" ? value : parsed.origin;
  } catch {
    return value;
  }
};

