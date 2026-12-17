import { configureStore } from "@reduxjs/toolkit";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import Preferences from "./Preferences";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { rootReducer, type RootState } from "../../store/store";
import { setDisplayOutputsForChurch } from "../../store/displayOutputsSlice";
import { setControllerProfilesForChurch } from "../../store/controllerProfilesSlice";
import { getDefaultControllerProfiles, type ControllerProfile } from "../../utils/controllerProfiles";

const mockWriteControllerDefaultSend = jest.fn();
const mockShowToast = jest.fn();

jest.mock("../../utils/controllerProfilesWriter", () => ({
  writeControllerDefaultSend: (...args: unknown[]) =>
    mockWriteControllerDefaultSend(...args),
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
const firebaseDb = {};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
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
  owner: {
    churchId?: string;
    userId?: string;
    firebaseDb?: object;
    sharedDataReady?: boolean;
  } = {},
) => {
  const tree = (nextAccess: typeof access, nextOwner: typeof owner) => (
    <Provider store={store}>
      <GlobalInfoContext.Provider value={{
        access: nextAccess,
        firebaseDb: nextOwner.firebaseDb ?? firebaseDb,
        churchId: nextOwner.churchId ?? "church-1",
        userId: nextOwner.userId ?? "user-1",
        sharedDataReady: nextOwner.sharedDataReady ?? true,
      } as never}>
        <ControllerInfoContext.Provider value={{ isMobile: false } as never}>
          <Preferences />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </Provider>
  );
  const view = render(tree(access, owner));
  return {
    ...view,
    rerenderOwner: (
      nextAccess: typeof access,
      nextOwner: typeof owner,
    ) => view.rerender(tree(nextAccess, nextOwner)),
  };
};

const savedProfileWith = (
  profile: ControllerProfile,
  outputId: string,
  enabled: boolean,
): ControllerProfile => ({
  ...profile,
  defaultSendOutputIds: enabled
    ? Array.from(new Set([...profile.defaultSendOutputIds, outputId]))
    : profile.defaultSendOutputIds.filter((id) => id !== outputId),
});

beforeEach(() => {
  mockWriteControllerDefaultSend.mockReset().mockImplementation((
    _db: unknown,
    _churchId: string,
    profile: ControllerProfile,
    outputId: string,
    enabled: boolean,
  ) => Promise.resolve(savedProfileWith(profile, outputId, enabled)));
  mockShowToast.mockClear();
});

describe("controller default send displays in Preferences", () => {
  it("persists a successful target change on the active controller profile", async () => {
    const user = userEvent.setup();
    const store = makeStore(["monitor"]);
    renderPreferences(store);

    expect(screen.getByRole("switch", { name: "Stage:" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Main:" })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Main:" }));

    await waitFor(() => expect(
      store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds,
    ).toEqual(["monitor", "projector"]));
    await waitFor(() => expect(mockWriteControllerDefaultSend).toHaveBeenCalledWith(
      expect.any(Object),
      "church-1",
      expect.objectContaining({ id: "presentation" }),
      "projector",
      true,
      expect.any(Array),
      expect.any(Function),
    ));
  });

  it("keeps the saved selection after a rejected save and reports the failure", async () => {
    const save = deferred<ControllerProfile | null>();
    mockWriteControllerDefaultSend.mockReturnValue(save.promise);
    const user = userEvent.setup();
    const store = makeStore(["monitor"]);
    renderPreferences(store);

    await user.click(screen.getByRole("switch", { name: "Main:" }));
    expect(screen.getByRole("switch", { name: "Main:" })).not.toBeChecked();
    await act(async () => {
      store.dispatch(setControllerProfilesForChurch({
        churchId: "church-1",
        data: getDefaultControllerProfiles().map((profile) => profile.id === "presentation"
          ? { ...profile, outputIds: ["projector", "monitor", "stream"], outputsConfigured: true, defaultSendOutputIds: ["monitor", "projector"] }
          : profile),
      }));
      save.resolve(null);
      await save.promise;
    });

    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(
      "Couldn't save default displays. Check your connection and try again.",
      "error",
    ));
    expect(screen.getByRole("switch", { name: "Main:" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Stage:" })).toBeChecked();
    expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds).toEqual(["monitor", "projector"]);
  });

  it("communicates pending saves and applies overlapping changes one target at a time", async () => {
    const firstSave = deferred<ControllerProfile | null>();
    const secondSave = deferred<ControllerProfile | null>();
    mockWriteControllerDefaultSend
      .mockImplementationOnce(() => firstSave.promise)
      .mockImplementationOnce(() => secondSave.promise);
    const user = userEvent.setup();
    const store = makeStore(["monitor"]);
    renderPreferences(store);

    await user.click(screen.getByRole("switch", { name: "Main:" }));
    expect(screen.getByRole("status")).toHaveTextContent("Saving default display preferences");
    expect(screen.getByRole("switch", { name: "Main:" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Main:" })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Stage:" }));

    expect(mockWriteControllerDefaultSend).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("switch", { name: "Stage:" })).toBeDisabled();
    await act(async () => {
      secondSave.resolve({
        ...getDefaultControllerProfiles()[0],
        id: "presentation",
        outputIds: ["projector", "monitor", "stream"],
        outputsConfigured: true,
        defaultSendOutputIds: [],
      });
      await secondSave.promise;
    });
    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds).toEqual([]));
    await act(async () => {
      firstSave.resolve({
        ...getDefaultControllerProfiles()[0],
        id: "presentation",
        outputIds: ["projector", "monitor", "stream"],
        outputsConfigured: true,
        defaultSendOutputIds: ["monitor", "projector"],
      });
      await firstSave.promise;
    });

    await waitFor(() => expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds).toEqual(["projector"]));
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("does not apply a late transaction result over a newer Firebase snapshot", async () => {
    const save = deferred<ControllerProfile | null>();
    mockWriteControllerDefaultSend.mockReturnValue(save.promise);
    const user = userEvent.setup();
    const store = makeStore(["monitor"]);
    renderPreferences(store);

    await user.click(screen.getByRole("switch", { name: "Main:" }));
    await act(async () => {
      store.dispatch(setControllerProfilesForChurch({
        churchId: "church-1",
        data: getDefaultControllerProfiles().map((profile) => profile.id === "presentation"
          ? { ...profile, outputIds: ["projector", "monitor", "stream"], outputsConfigured: true, defaultSendOutputIds: ["monitor"] }
          : profile),
      }));
      save.resolve({
        ...getDefaultControllerProfiles()[0],
        id: "presentation",
        outputIds: ["projector", "monitor", "stream"],
        outputsConfigured: true,
        defaultSendOutputIds: ["monitor", "projector"],
      });
      await save.promise;
    });

    await waitFor(() => expect(screen.getByRole("switch", { name: "Main:" })).not.toBeDisabled());
    expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds).toEqual(["monitor"]);
  });

  it.each(["church", "account", "permission", "auth"] as const)(
    "ignores a late completion after the %s owner boundary changes",
    async (boundary) => {
      const save = deferred<ControllerProfile | null>();
      mockWriteControllerDefaultSend.mockReturnValue(save.promise);
      const user = userEvent.setup();
      const store = makeStore(["monitor"]);
      const view = renderPreferences(store);

      await user.click(screen.getByRole("switch", { name: "Main:" }));
      if (boundary === "church") {
        view.rerenderOwner("full", { churchId: "church-2", userId: "user-1", firebaseDb });
      } else if (boundary === "account") {
        view.rerenderOwner("full", { churchId: "church-1", userId: "user-2", firebaseDb });
      } else if (boundary === "auth") {
        view.rerenderOwner("full", { churchId: "church-1", userId: "user-1", firebaseDb, sharedDataReady: false });
      } else {
        view.rerenderOwner("view", { churchId: "church-1", userId: "user-1", firebaseDb });
      }
      await act(async () => {
        save.resolve({
          ...getDefaultControllerProfiles()[0],
          id: "presentation",
          outputIds: ["projector", "monitor", "stream"],
          outputsConfigured: true,
          defaultSendOutputIds: ["monitor", "projector"],
        });
        await save.promise;
      });

      await waitFor(() => expect(mockWriteControllerDefaultSend).toHaveBeenCalledTimes(1));
      expect(mockWriteControllerDefaultSend.mock.calls[0][1]).toBe("church-1");
      expect(store.getState().controllerProfiles.list.find((profile) => profile.id === "presentation")?.defaultSendOutputIds).toEqual(["monitor"]);
      expect(mockShowToast).not.toHaveBeenCalled();
    },
  );

  it("waits for the active church snapshot before accepting a save", async () => {
    const store = makeStore(["monitor"]);
    renderPreferences(store, "full", { churchId: "church-2", userId: "user-1" });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading controller display settings",
    );
    expect(screen.queryByRole("switch", { name: "Main:" })).not.toBeInTheDocument();
    expect(mockWriteControllerDefaultSend).not.toHaveBeenCalled();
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
