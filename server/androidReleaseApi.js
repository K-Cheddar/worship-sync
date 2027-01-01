export const createAndroidReleaseHandler = (releaseService) => async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.status(200).json(await releaseService.lookup());
  } catch {
    res.status(200).json({ status: "unavailable" });
  }
};
