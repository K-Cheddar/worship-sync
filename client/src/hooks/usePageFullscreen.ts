import { useCallback, useEffect, useState } from "react";

export const usePageFullscreen = () => {
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement));

  useEffect(() => {
    const updateFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  const canToggleFullscreen = Boolean(
    document.fullscreenEnabled &&
      typeof document.documentElement.requestFullscreen === "function" &&
      typeof document.exitFullscreen === "function",
  );

  const toggleFullscreen = useCallback(() => {
    const transition = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    void transition.catch(() => undefined);
  }, []);

  return { isFullscreen, canToggleFullscreen, toggleFullscreen };
};
