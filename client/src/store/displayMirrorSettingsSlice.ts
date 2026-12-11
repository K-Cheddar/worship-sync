import { createSlice, PayloadAction } from "@reduxjs/toolkit";

type DisplayMirrorSettingsState = {
  raw: unknown;
  isLoaded: boolean;
  syncedChurchId?: string | null;
};

const initialState: DisplayMirrorSettingsState = {
  raw: null,
  isLoaded: false,
  syncedChurchId: null,
};

export const displayMirrorSettingsSlice = createSlice({
  name: "displayMirrorSettings",
  initialState,
  reducers: {
    setDisplayMirrorSettingsForChurch: (
      state,
      action: PayloadAction<{ churchId: string; data: unknown }>,
    ) => {
      state.raw = action.payload.data;
      state.isLoaded = true;
      state.syncedChurchId = action.payload.churchId;
    },
    setDisplayMirrorSettingsFromRemote: (
      state,
      action: PayloadAction<unknown>,
    ) => {
      state.raw = action.payload;
      state.isLoaded = true;
      state.syncedChurchId = null;
    },
    updateDisplayMirrorSettingLocal: (
      state,
      action: PayloadAction<{ churchId: string; outputId: string; setting: unknown }>,
    ) => {
      if (state.syncedChurchId !== action.payload.churchId) return;
      const current =
        state.raw && typeof state.raw === "object" && !Array.isArray(state.raw)
          ? (state.raw as Record<string, unknown>)
          : {};
      state.raw = { ...current, [action.payload.outputId]: action.payload.setting };
    },
  },
});

export const {
  setDisplayMirrorSettingsForChurch,
  setDisplayMirrorSettingsFromRemote,
  updateDisplayMirrorSettingLocal,
} = displayMirrorSettingsSlice.actions;

export const selectDisplayMirrorSettingsRaw = (state: {
  displayMirrorSettings?: DisplayMirrorSettingsState;
}) => state.displayMirrorSettings?.raw;

export const selectDisplayMirrorSettingsLoaded = (state: {
  displayMirrorSettings?: DisplayMirrorSettingsState;
}) => state.displayMirrorSettings?.isLoaded ?? false;

export const selectDisplayMirrorSettingsChurchId = (state: {
  displayMirrorSettings?: DisplayMirrorSettingsState;
}) => state.displayMirrorSettings?.syncedChurchId;

export default displayMirrorSettingsSlice.reducer;
