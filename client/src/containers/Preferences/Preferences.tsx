import { useSelector } from "../../hooks";
import { useStore } from "react-redux";
import Button from "../../components/Button/Button";
import { X, Plus, Minus, SunMedium } from "lucide-react";
import { useDispatch } from "react-redux";
import {
  setDefaultSongBackgroundBrightness,
  setDefaultTimerBackgroundBrightness,
  setSelectedPreference,
  setDefaultBibleBackgroundBrightness,
  setDefaultFreeFormBackgroundBrightness,
  SelectedPreferenceType,
  setDefaultSlidesPerRowMobile,
  setDefaultSlidesPerRow,
  setDefaultSlidesPerRowMusic,
  setDefaultSlidesPerRowMusicMobile,
  setDefaultFormattedLyricsPerRow,
  setDefaultMediaItemsPerRow,
  setDefaultPreferences,
  setScrollbarWidth,
} from "../../store/preferencesSlice";
import cn from "classnames";
import Icon from "../../components/Icon/Icon";
import Input from "../../components/Input/Input";
import Toggle from "../../components/Toggle/Toggle";
import RadioButton, { RadioGroup } from "../../components/RadioButton/RadioButton";
import { RootState } from "../../store/store";
import ErrorBoundary from "../../components/ErrorBoundary/ErrorBoundary";
import DisplayWindow from "../../components/DisplayWindow/DisplayWindow";
import { Slider } from "../../components/ui/Slider";
import { useCallback, useContext, useMemo, useRef, useState } from "react";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { AccessType, GlobalInfoContext } from "../../context/globalInfo";
import { useToast } from "../../context/toastContext";
import { useActiveControllerProfile } from "../../context/activeController";
import {
  selectControllerProfilesChurchId,
  selectControllerProfiles,
  selectControllerProfilesRemoteRevision,
  setControllerProfileDefaultSend,
} from "../../store/controllerProfilesSlice";
import {
  selectDisplayOutputs,
  selectDisplayOutputsChurchId,
} from "../../store/displayOutputsSlice";
import { getControllerDefaultSendIds, getControllerOutputs } from "../../utils/controllerProfiles";
import { writeControllerDefaultSend } from "../../utils/controllerProfilesWriter";

const Preferences = () => {
  const dispatch = useDispatch();
  const { showToast } = useToast();
  const { isMobile } = useContext(ControllerInfoContext) || {};
  const {
    access: currentAccess,
    firebaseDb,
    churchId,
    userId,
    sharedDataReady,
  } = useContext(GlobalInfoContext) || {};
  const store = useStore<RootState>();
  const activeController = useActiveControllerProfile();
  const displayOutputs = useSelector(selectDisplayOutputs);
  const controllerProfilesLoaded = useSelector(
    (state) => state.controllerProfiles?.isLoaded ?? false,
  );
  const controllerProfilesChurchId = useSelector(selectControllerProfilesChurchId);
  const displayOutputsLoaded = useSelector(
    (state) => state.displayOutputs?.isLoaded ?? false,
  );
  const displayOutputsChurchId = useSelector(selectDisplayOutputsChurchId);
  const controllerProfilesReady =
    sharedDataReady &&
    controllerProfilesLoaded &&
    controllerProfilesChurchId === churchId;
  const displayOutputsReady =
    sharedDataReady && displayOutputsLoaded && displayOutputsChurchId === churchId;
  const [pendingDefaultSendKeys, setPendingDefaultSendKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const ownerRef = useRef({
    churchId,
    firebaseDb,
    userId,
    sharedDataReady,
    access: currentAccess,
    controllerId: activeController.id,
    generation: 0,
  });
  const previousOwner = ownerRef.current;
  if (
    previousOwner.churchId !== churchId ||
    previousOwner.firebaseDb !== firebaseDb ||
    previousOwner.userId !== userId ||
    previousOwner.sharedDataReady !== sharedDataReady ||
    previousOwner.access !== currentAccess ||
    previousOwner.controllerId !== activeController.id
  ) {
    ownerRef.current = {
      churchId,
      firebaseDb,
      userId,
      sharedDataReady,
      access: currentAccess,
      controllerId: activeController.id,
      generation: previousOwner.generation + 1,
    };
  }

  const eligibleDefaultOutputs = useMemo(
    () => getControllerOutputs(activeController, displayOutputs),
    [activeController, displayOutputs],
  );
  const savedDefaultSendIds = useMemo(
    () => new Set(getControllerDefaultSendIds(activeController, displayOutputs)),
    [activeController, displayOutputs],
  );
  const updateDefaultSend = useCallback(async (outputId: string, enabled: boolean) => {
    if (
      currentAccess !== "full" ||
      !controllerProfilesReady ||
      !displayOutputsReady ||
      !firebaseDb ||
      !churchId
    ) return;
    const state = store.getState();
    const profile = selectControllerProfiles(state).find(
      (candidate) => candidate.id === activeController.id,
    );
    const outputs = selectDisplayOutputs(state);
    if (
      !profile ||
      !getControllerOutputs(profile, outputs).some((output) => output.id === outputId)
    ) return;
    const pendingKey = `${userId ?? ""}\u001f${churchId}\u001f${profile.id}\u001f${outputId}`;
    if (pendingDefaultSendKeys.has(pendingKey)) return;
    const startedFor = ownerRef.current;
    const remoteRevision = selectControllerProfilesRemoteRevision(state);
    const isCurrentOperationOwner = () =>
      ownerRef.current.generation === startedFor.generation &&
      ownerRef.current.access === "full" &&
      ownerRef.current.sharedDataReady === true;
    setPendingDefaultSendKeys((current) => new Set(current).add(pendingKey));
    try {
      const savedProfile = await writeControllerDefaultSend(
        firebaseDb,
        churchId,
        profile,
        outputId,
        enabled,
        outputs,
        isCurrentOperationOwner,
      );
      const stillOwnsResult = isCurrentOperationOwner();
      if (!savedProfile) {
        if (stillOwnsResult) {
          showToast(
            "Couldn't save default displays. Check your connection and try again.",
            "error",
          );
        }
        return;
      }
      if (!stillOwnsResult) return;
      const latestState = store.getState();
      // A Firebase snapshot arriving during the transaction is newer authority
      // than its acknowledgement, which may otherwise roll Redux backward.
      if (
        selectControllerProfilesRemoteRevision(latestState) !== remoteRevision
      ) return;
      const savedIsEligible = getControllerOutputs(
        savedProfile,
        selectDisplayOutputs(latestState),
      ).some((output) => output.id === outputId);
      const savedEnabled =
        savedIsEligible && savedProfile.defaultSendOutputIds.includes(outputId);
      dispatch(
        setControllerProfileDefaultSend({
          id: profile.id,
          outputId,
          enabled: savedEnabled,
        }),
      );
    } finally {
      setPendingDefaultSendKeys((current) => {
        const next = new Set(current);
        next.delete(pendingKey);
        return next;
      });
    }
  }, [activeController.id, churchId, controllerProfilesReady, currentAccess, dispatch, displayOutputsReady, firebaseDb, pendingDefaultSendKeys, showToast, store, userId]);

  const {
    preferences: {
      defaultSongBackground,
      defaultTimerBackground,
      defaultBibleBackground,
      defaultFreeFormBackground,
      defaultSongBackgroundBrightness,
      defaultTimerBackgroundBrightness,
      defaultBibleBackgroundBrightness,
      defaultFreeFormBackgroundBrightness,
      defaultSlidesPerRow,
      defaultSlidesPerRowMobile,
      defaultSlidesPerRowMusic,
      defaultSlidesPerRowMusicMobile,
      defaultFormattedLyricsPerRow,
      defaultMediaItemsPerRow,
      defaultShouldShowItemEditor,
      defaultIsMediaExpanded,
      defaultBibleFontMode,
      defaultFreeFormFontMode,
    },
    selectedPreference,
    scrollbarWidth,
  } = useSelector((state: RootState) => state.undoable.present.preferences);

  const backgroundPreferences = [
    {
      label: "Song Defaults",
      preference: "defaultSongBackground",
      background: defaultSongBackground,
      brightness: defaultSongBackgroundBrightness,
      setBrightness: setDefaultSongBackgroundBrightness,
    },
    {
      label: "Timer Defaults",
      preference: "defaultTimerBackground",
      background: defaultTimerBackground,
      brightness: defaultTimerBackgroundBrightness,
      setBrightness: setDefaultTimerBackgroundBrightness,
    },
    {
      label: "Bible Defaults",
      preference: "defaultBibleBackground",
      background: defaultBibleBackground,
      brightness: defaultBibleBackgroundBrightness,
      setBrightness: setDefaultBibleBackgroundBrightness,
    },
    {
      label: "Custom Item Defaults",
      preference: "defaultFreeFormBackground",
      background: defaultFreeFormBackground,
      brightness: defaultFreeFormBackgroundBrightness,
      setBrightness: setDefaultFreeFormBackgroundBrightness,
    },
  ];

  const perRowPreferences = [
    {
      label: "Slides Per Row",
      value: defaultSlidesPerRow,
      setValue: setDefaultSlidesPerRow,
      max: 7,
      min: 1,
      access: ["full"],
    },
    {
      label: "Slides Per Row Mobile",
      value: defaultSlidesPerRowMobile,
      setValue: setDefaultSlidesPerRowMobile,
      max: 7,
      min: 1,
      access: ["full"],
    },
    {
      label: "Slides Per Row",
      value: defaultSlidesPerRowMusic,
      setValue: setDefaultSlidesPerRowMusic,
      max: 7,
      min: 1,
      access: ["music"],
    },
    {
      label: "Slides Per Row Mobile",
      value: defaultSlidesPerRowMusicMobile,
      setValue: setDefaultSlidesPerRowMusicMobile,
      max: 7,
      min: 1,
      access: ["music"],
    },
    {
      label: "Formatted Lyrics Per Row",
      value: defaultFormattedLyricsPerRow,
      setValue: setDefaultFormattedLyricsPerRow,
      max: 4,
      min: 1,
      access: ["full"],
    },
    {
      label: "Media Items Per Row",
      value: defaultMediaItemsPerRow,
      setValue: setDefaultMediaItemsPerRow,
      max: 7,
      min: 2,
      access: ["full"],
    },
  ];

  const visibilityPreferences = [
    {
      label: "Show Item Editor",
      value: defaultShouldShowItemEditor,
      property: "defaultShouldShowItemEditor",
    },
    {
      label: "Is Media Expanded",
      value: defaultIsMediaExpanded,
      property: "defaultIsMediaExpanded",
    },
  ];

  const itemPreferences = [
    {
      label: "Bible Overflow Mode",
      value: defaultBibleFontMode,
      property: "defaultBibleFontMode",
      options: ["fit", "separate", "multiple"],
    },
    {
      label: "Custom Item Overflow Mode",
      value: defaultFreeFormFontMode,
      property: "defaultFreeFormFontMode",
      options: ["fit", "separate"],
    },
  ];

  return (
    <ErrorBoundary>
      {currentAccess === "full" && (
        <ul className="flex flex-wrap gap-6 justify-center">
          {backgroundPreferences.map(
            ({ label, preference, background, brightness, setBrightness }) => (
              <li
                key={preference}
                className={cn("flex flex-col gap-2 p-2 w-fit")}
              >
                <p className="font-semibold text-center border-b-2 border-gray-400 pb-2 text-lg">
                  {label}
                </p>
                <section className="flex gap-2 items-center flex-wrap">
                  <p className="font-semibold">Background:</p>
                  <Button
                    variant="none"
                    padding="p-0"
                    className={cn(
                      "w-fit lg:min-w-[14vw] max-lg:min-w-[35vw] aspect-video self-center border-4 flex gap-2 items-center justify-center",
                      selectedPreference === preference
                        ? "border-cyan-400"
                        : "border-gray-500 hover:border-gray-300"
                    )}
                    onClick={() => {
                      const wasUnselected = selectedPreference !== preference;
                      dispatch(
                        setSelectedPreference(
                          preference as SelectedPreferenceType
                        )
                      );
                      if (wasUnselected) {
                        showToast(
                          "Pick an item from Media, then click Set Background."
                        );
                      }
                    }}
                  >
                    {background ? (
                      <DisplayWindow
                        width={isMobile ? 35 : 14}
                        displayType="projector"
                        shouldPlayVideo
                        boxes={[
                          {
                            background: background.background,
                            id: `${preference}-display-window`,
                            width: 100,
                            height: 100,
                            brightness,
                            mediaInfo: background.mediaInfo,
                          },
                        ]}
                      />
                    ) : (
                      <p>None</p>
                    )}
                  </Button>
                  <Button
                    variant="primary"
                    svg={X}
                    onClick={() => {
                      dispatch(setDefaultPreferences({ [preference]: "" }));
                    }}
                  ></Button>
                </section>
                <section className="flex flex-wrap gap-2 items-center">
                  <p className="font-semibold">Background Brightness:</p>
                  <Icon size="xl" svg={SunMedium} color="#fbbf24" />
                  <Slider
                    className="min-w-28 w-32 shrink-0"
                    value={[brightness]}
                    min={10}
                    max={100}
                    step={1}
                    onValueChange={(v: number[]) =>
                      dispatch(setBrightness(v[0] ?? brightness))
                    }
                    aria-label={`${label} default background brightness`}
                  />
                  <Input
                    label="Brightness"
                    type="number"
                    value={brightness}
                    onChange={(val) => dispatch(setBrightness(val as number))}
                    inputTextSize="text-xs"
                    hideLabel
                    data-ignore-undo="true"
                    max={100}
                    min={10}
                  />
                </section>
              </li>
            )
          )}
        </ul>
      )}
      <h2 className="text-lg font-semibold text-center mb-4 mt-8 border-b-2 border-gray-400 pb-2">
        Default Items Per Row
      </h2>
      <ul className="flex flex-col gap-6 items-center">
        {perRowPreferences
          .filter(
            ({ access }) =>
              access && access.includes(currentAccess as AccessType)
          )
          .map(({ label, value, setValue, max, min }) => (
            <li
              key={label}
              className={cn("grid grid-cols-2 gap-2 items-center p-2")}
            >
              <p className="font-semibold">{label}:</p>
              <section className="flex gap-2 items-center">
                <Button
                  svg={Minus}
                  variant="tertiary"
                  onClick={() => dispatch(setValue(value - 1))}
                />
                <Input
                  label={label}
                  type="number"
                  value={value}
                  onChange={(val) => dispatch(setValue(val as number))}
                  inputTextSize="text-xs"
                  hideLabel
                  data-ignore-undo="true"
                  max={max}
                  min={min}
                />
                <Button
                  svg={Plus}
                  variant="tertiary"
                  onClick={() => dispatch(setValue(value + 1))}
                />
              </section>
            </li>
          ))}
      </ul>
      {currentAccess === "full" && (
        <section className="mx-auto mt-8 flex w-full max-w-3xl flex-col gap-3 border-t-2 border-gray-400 pt-5">
          <h2 className="text-center text-lg font-semibold">
            Default displays for new items
          </h2>
          <p className="text-center text-sm text-gray-400">
            New items on {activeController.name} start with these displays selected. Leave all off to use every display assigned to this controller.
          </p>
          {!controllerProfilesReady || !displayOutputsReady ? (
            <p role="status" className="text-center text-sm text-gray-400">
              Loading controller display settings...
            </p>
          ) : eligibleDefaultOutputs.length === 0 ? (
            <p className="text-center text-sm text-gray-400">
              No enabled push displays are assigned to this controller yet.
            </p>
          ) : (
            <div aria-busy={pendingDefaultSendKeys.size > 0}>
              {pendingDefaultSendKeys.size > 0 && (
                <p role="status" className="mb-2 text-center text-sm text-gray-400">
                  Saving default display preferences...
                </p>
              )}
              <fieldset
                className="flex flex-wrap justify-center gap-x-5 gap-y-2 border-0 p-0"
                aria-label={`${activeController.name} default displays for new items`}
                disabled={!firebaseDb || !churchId}
              >
                {eligibleDefaultOutputs.map((output) => {
                  const pendingKey = `${userId ?? ""}\u001f${churchId}\u001f${activeController.id}\u001f${output.id}`;
                  return (
                    <Toggle
                      key={output.id}
                      label={output.name}
                      value={savedDefaultSendIds.has(output.id)}
                      disabled={pendingDefaultSendKeys.has(pendingKey)}
                      onChange={(enabled) => updateDefaultSend(output.id, enabled)}
                    />
                  );
                })}
              </fieldset>
            </div>
          )}
        </section>
      )}
      {currentAccess === "full" && (
        <>
          <h2 className="text-lg font-semibold text-center mb-4 mt-8 border-b-2 border-gray-400 pb-2">
            Default Visibility
          </h2>
          <ul className="flex flex-col gap-6 items-center">
            {visibilityPreferences.map(({ label, value, property }) => (
              <li
                key={label}
                className={cn("grid grid-cols-2 gap-2 items-center p-2")}
              >
                <p className="font-semibold text-right">{label}:</p>
                <section className="flex gap-2 items-center px-2">
                  <RadioGroup
                    value={value ? "shown" : "hidden"}
                    onValueChange={(v) =>
                      dispatch(
                        setDefaultPreferences({ [property]: v === "shown" })
                      )
                    }
                    className="flex gap-2 items-center"
                  >
                    <RadioButton optionValue="shown" label="Shown" />
                    <RadioButton optionValue="hidden" label="Hidden" />
                  </RadioGroup>
                </section>
              </li>
            ))}
          </ul>
          <h2 className="text-lg font-semibold text-center mb-4 mt-8 border-b-2 border-gray-400 pb-2">
            Item Preferences
          </h2>
          <ul className="flex flex-col gap-6 items-center">
            {itemPreferences.map(({ label, value, property, options }) => (
              <li
                key={label}
                className={cn(
                  "grid grid-cols-2 gap-2 items-center p-2 justify-center"
                )}
              >
                <p className="font-semibold text-right">{label}:</p>
                <section className="flex gap-2 items-center px-2">
                  <RadioGroup
                    value={value}
                    onValueChange={(v) =>
                      dispatch(setDefaultPreferences({ [property]: v }))
                    }
                    className="flex flex-wrap gap-2 items-center"
                  >
                    {options.map((option) => (
                      <RadioButton
                        key={option}
                        optionValue={option}
                        label={option}
                        labelClassName="capitalize"
                      />
                    ))}
                  </RadioGroup>
                </section>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2 className="text-lg font-semibold text-center mb-4 mt-8 border-b-2 border-gray-400 pb-2">
        Scrollbar Width
      </h2>
      <RadioGroup
        value={scrollbarWidth}
        onValueChange={(v) =>
          dispatch(
            setScrollbarWidth(v as "thin" | "auto" | "none")
          )
        }
        className="flex gap-6 items-center justify-center"
      >
        <RadioButton optionValue="thin" label="Thin" />
        <RadioButton optionValue="auto" label="Auto" />
        <RadioButton optionValue="none" label="None" />
      </RadioGroup>
    </ErrorBoundary>
  );
};

export default Preferences;
