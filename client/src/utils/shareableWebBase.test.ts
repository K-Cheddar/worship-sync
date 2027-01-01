import { resolveCapacitorShareableWebBase } from "./shareableWebBase";

describe("resolveCapacitorShareableWebBase", () => {
  it("uses an explicit public web URL for staging builds", () => {
    expect(
      resolveCapacitorShareableWebBase("https://staging.worshipsync.net/app/"),
    ).toBe("https://staging.worshipsync.net/app");
  });

  it("uses production as the safe fallback for a development build", () => {
    expect(resolveCapacitorShareableWebBase()).toBe(
      "https://www.worshipsync.net",
    );
  });

  it("preserves an explicitly configured local development origin", () => {
    expect(
      resolveCapacitorShareableWebBase("https://local.worshipsync.net:3000/"),
    ).toBe("https://local.worshipsync.net:3000");
  });

  it("uses the public WorshipSync site for production native builds", () => {
    expect(resolveCapacitorShareableWebBase()).toBe(
      "https://www.worshipsync.net",
    );
  });

  it.each([
    "file:///android_asset/public",
    "https://user:pass@private.example",
    "not a URL",
  ])("rejects an unsafe configured web URL (%s)", (configured) => {
    expect(resolveCapacitorShareableWebBase(configured)).toBe(
      "https://www.worshipsync.net",
    );
  });
});
