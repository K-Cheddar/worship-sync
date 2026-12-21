/** Keep cache IPC batches bounded before they reach the Electron main process. */
export const MEDIA_CACHE_MAX_URLS_PER_REQUEST = 50;

export const chunkMediaCacheUrls = (urls: readonly string[]): string[][] => {
  const batches: string[][] = [];
  for (let offset = 0; offset < urls.length; offset += MEDIA_CACHE_MAX_URLS_PER_REQUEST) {
    batches.push(urls.slice(offset, offset + MEDIA_CACHE_MAX_URLS_PER_REQUEST));
  }
  return batches;
};
