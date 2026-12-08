import { configureStore } from "@reduxjs/toolkit";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import Preferences from "./Preferences";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { rootReducer, type RootState } from "../../store/store";
import { setDisplayOutputsForChurch } from "../../store/displayOutputsSlice";
import { setControllerProfilesForChurch } from "../../store/controllerProfilesSlice";
import { getDefaultControllerProfiles } from "../../utils/controllerProfiles";

const mockWriteControllerProfiles = jest.fn().mockResolvedValue(true);
const mockShowToast = jest.fn();

jest.mock("../../utils/controllerProfilesWriter", () => ({
  writeControllerProfiles: (...args: unknown[]) =>
    mockWriteControllerProfiles(...args),
}));

jest.mock("../../context/toastContext", () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

jest.mock("../../components/DisplayWindow/DisplayWindow", () => () => null);

const outputs = {
  projector: { id: "projector", type: "projector", name: "Main", order: 0 },
  monitor: { id: "monitor", type: "monitor", name: "Stage", order: 1 },
  stream: { id: "stream", type: "stream", name: "Stream", order: 2 },
};

const makeStore = (defaultSendOutputIds: string[] = ["monitor"]) => {
  const store = configureStore({ reducer: rootReducer as (state: RootState | undefined, action: { type: string }) => RootState });
  store.dispatch(setDisplayOutputsForChurch({ churchId: "church-1", data: outputs }));
  store.dispatch(setControllerProfilesForChurch({
    churchId: "church-1",
    data: getDefaultControllerProfiles().map((profile) =>
      profile.id === "presentation"
        ? {
            ...profile,
            outputIds: ["projector", "monitor", "stream"],
            outputsConfigured: true,
            defaultSendOutputIds,
          }
        : profile,
    ),
  }));
  return store;
};

const renderPreferences = (
  store: ReturnType<typeof makeStore>,
  access: "full" | "music" | "view" = "full",
) => render(
  <Provider store={store}>
    <GlobalInfoContext.Provider value={{ access, firebaseDb: {}, churchId: "church-1" } as never}>
      <ControllerInfoContext.Provider value={{ isMobile: false } as never}>
        <Preferences />
      </ControllerInfoContext.Provider>
    </GlobalInfoContext.Provider>
  </Provider>,
);

beforeEach(() => {
  mockWriteControllerProfiles.mockClear().mockResolvedValue(true);
  mockShowToast.mockClear();
});

describe("controller default send displays in Preferences", () => {
  it("preserves the saved selection and writes changes to the active controller profile", async () => {
    const user = userEvent.setup();
    const store = makeStore(["monitor"]);
    renderPreferences(store);

    expect(screen.getByRole("switch", { name: "Stage:" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Main:" })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Main:" }));

    await waitFor(() => expect(
      store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds,
    ).toEqual(["monitor", "projector"]));
    await waitFor(() => expect(mockWriteControllerProfiles).toHaveBeenCalledWith(
      expect.any(Object),
      "church-1",
      expect.arrayContaining([expect.objectContaining({ id: "presentation", defaultSendOutputIds: ["monitor", "projector"] })]),
      expect.any(Array),
    ));
  });

  it("keeps the empty-selection fallback and hides the setting from non-full access", async () => {
    const user = userEvent.setup();
    const store = makeStore([]);
    const view = renderPreferences(store);
    expect(screen.getByText(/Leave all off to use every display assigned to this controller/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Main:" })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Main:" }));
    await user.click(screen.getByRole("switch", { name: "Main:" }));
    await waitFor(() => expect(
      store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds,
    ).toEqual([]));

    view.unmount();
    const viewOnlyStore = makeStore(["monitor"]);
    renderPreferences(viewOnlyStore, "view");
    expect(screen.queryByText("Default displays for new items")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Stage:" })).not.toBeInTheDocument();
  });
});
