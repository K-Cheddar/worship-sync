export const DEFAULT_BIBLE_VERSION = "nkjv" as const;

export const bibleVersions = [
  { value: "asv", label: "American Standard Version" },
  { value: "esv", label: "English Standard Version" },
  { value: "kjv", label: "King James Version" },
  { value: "niv", label: "New International Version" },
  { value: "nirv", label: "New International Reader's Version" },
  { value: "nkjv", label: "New King James Version" },
  { value: "nlt", label: "New Living Translation" },
  { value: "amp", label: "Amplified Bible" },
  { value: "ceb", label: "Common English Bible" },
  { value: "cev", label: "Contemporary English Version" },
  { value: "csb", label: "Christian Standard Bible" },
  { value: "erv", label: "Easy to Read Version" },
  { value: "gw", label: "God's Word" },
  { value: "gnt", label: "Good News Translation" },
  { value: "nasb", label: "New American Standard Bible" },
  { value: "ncv", label: "New Century Version" },
].sort((a, b) => a.label.localeCompare(b.label));

const bibleVersionValues = new Set(bibleVersions.map(({ value }) => value));

export const normalizeBibleVersion = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return bibleVersionValues.has(normalized) ? normalized : null;
};

export const isBibleVersion = (value: unknown): boolean =>
  normalizeBibleVersion(value) !== null;

export const resolveBibleVersion = (value: unknown): string =>
  normalizeBibleVersion(value) || DEFAULT_BIBLE_VERSION;
