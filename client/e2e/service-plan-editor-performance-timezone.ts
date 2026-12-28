export const useChurchServiceTimeZone = () => ({
  status: "ready" as const,
  timeZone: "America/New_York",
  isConfigured: true,
  legacyTimeZoneSuggestion: null,
  refresh: async () => undefined,
});
