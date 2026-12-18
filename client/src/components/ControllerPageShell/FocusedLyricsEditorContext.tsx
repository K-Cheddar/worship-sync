import { createContext } from "react";

export type FocusedLyricsEditorContextValue = {
  setEditorOpen: (editorId: string, open: boolean) => void;
};

export const FocusedLyricsEditorContext =
  createContext<FocusedLyricsEditorContextValue | null>(null);
