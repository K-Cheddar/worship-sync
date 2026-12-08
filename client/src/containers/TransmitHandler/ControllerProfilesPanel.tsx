import { useCallback, useContext, useMemo, useRef, useState } from "react";
import { useStore } from "react-redux";
import { Copy, Plus, Trash2 } from "lucide-react";
import Button from "../../components/Button/Button";
import Input from "../../components/Input/Input";
import TextArea from "../../components/TextArea/TextArea";
import Toggle from "../../components/Toggle/Toggle";
import EntityIconPicker from "../../components/icons/EntityIconPicker";
import { useDispatch, useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useToast } from "../../context/toastContext";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import {
  addControllerProfile,
  removeControllerProfile,
  renameControllerProfile,
  selectControllerProfiles,
  setControllerProfileDescription,
  setControllerProfileEnabled,
  setControllerProfileHomeIcon,
} from "../../store/controllerProfilesSlice";
import { RootState } from "../../store/store";
import {
  ControllerProfile,
  getDefaultControllerProfileDescription,
  OVERLAY_CONTROLLER_ID,
  PRESENTATION_CONTROLLER_ID,
  isBuiltInControllerId,
  getControllerProfilesInNavigationOrder,
  controllerOwnsOutput,
} from "../../utils/controllerProfiles";
import {
  CONTROLLER_RECOMMENDED_ICON_GROUPS,
  getLegacyControllerHomeIcon,
  getRenderableControllerHomeIcon,
} from "../../utils/controllerAppearance";
import { writeControllerProfiles } from "../../utils/controllerProfilesWriter";
import { isPushOutputType } from "../../utils/displayOutputs";
import { buildShareableHashRouterUrl } from "../../utils/environment";

const SAVE_ERROR =
  "Couldn't save that controller. Check your connection and try again.";

const getControllerPath = (profile: ControllerProfile) =>
  profile.id === PRESENTATION_CONTROLLER_ID
    ? "/controller"
    : profile.id === OVERLAY_CONTROLLER_ID
      ? "/overlay-controller"
      : `/aux-controller/${profile.id}`;

/**
 * Controllers tab: administer which operator surfaces exist and how they look.
 *
 * The built-in controllers are listed but not editable here. They ship
 * unrestricted so a church that never opens this page keeps behaving exactly as
 * it did, and narrowing the presentation controller from a settings page is a
 * much bigger decision than it looks — it would stop existing items reaching
 * displays they already reach.
 */
const ControllerProfilesPanel = () => {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const { showToast } = useToast();
  const { firebaseDb, churchId } = useContext(GlobalInfoContext) || {};

  const profiles = useSelector(selectControllerProfiles);
  const outputs = useSelector(selectDisplayOutputs);
  const isLoaded = useSelector(
    (state: RootState) => state.controllerProfiles?.isLoaded ?? false,
  );

  const [pendingName, setPendingName] = useState<Record<string, string>>({});
  const [pendingDescription, setPendingDescription] = useState<
    Record<string, string>
  >({});
  const persistenceQueue = useRef<Promise<void>>(Promise.resolve());

  const pushOutputs = useMemo(
    () => outputs.filter((o) => isPushOutputType(o.type)),
    [outputs],
  );

  /**
   * Persist whatever the store holds after a dispatch.
   *
   * Reading back from the store rather than recomputing keeps this honest when
   * a reducer declines an edit — the panel then saves what actually happened.
   */
  const persist = useCallback(
    (previous: ControllerProfile[]) => {
      const next = selectControllerProfiles(store.getState());
      const result = persistenceQueue.current
        .catch(() => undefined)
        .then(() =>
          writeControllerProfiles(firebaseDb, churchId, next, previous),
        );
      persistenceQueue.current = result.then(
        () => undefined,
        () => undefined,
      );
      return result.then((saved) => {
        if (!saved) showToast(SAVE_ERROR, "error");
        return saved;
      });
    },
    [churchId, firebaseDb, showToast, store],
  );

  const withPersist = useCallback(
    (action: Parameters<typeof dispatch>[0]) => {
      if (!isLoaded) return;
      const previous = selectControllerProfiles(store.getState());
      dispatch(action);
      void persist(previous);
    },
    [dispatch, isLoaded, persist, store],
  );

  const auxProfiles = profiles.filter((p) => p.type === "aux-presentation");
  /**
   * Built-ins are configured here like any other controller, but they are
   * product surfaces with fixed routes: they can be named, given displays, and
   * switched off (hidden from home, drive nothing), never removed. Retiring
   * them from the registry would strand routes that already exist.
   */
  const isFixedSurface = (profile: ControllerProfile) =>
    isBuiltInControllerId(profile.id);
  const builtInProfiles = getControllerProfilesInNavigationOrder(profiles).filter(isFixedSurface);

  const addController = () => {
    // Seed with nothing selected rather than guessing a display: pointing a new
    // controller at a screen that is already live is not a default anyone wants
    // applied silently.
    withPersist(addControllerProfile({ name: "New Controller" }));
  };

  const renderProfile = (profile: ControllerProfile) => {
    const fixed = isFixedSurface(profile);
    const controllerUrl = buildShareableHashRouterUrl(
      getControllerPath(profile),
    );
    const assignedOutputs = pushOutputs.filter((output) =>
      controllerOwnsOutput(profile, output.id),
    );
    const displaysUrl = buildShareableHashRouterUrl(
      `${getControllerPath(profile)}/displays`,
    );
    return (
      <li
        key={profile.id}
        className="flex flex-col gap-3 rounded-md border border-gray-600 bg-gray-800 p-3"
      >
        <div className="flex flex-wrap items-center gap-3">
          <Input
            label="Name"
            className="min-w-52 flex-1"
            value={pendingName[profile.id] ?? profile.name}
            onChange={(value) =>
              setPendingName((prev) => ({
                ...prev,
                [profile.id]: String(value),
              }))
            }
            onBlur={() => {
              const next = pendingName[profile.id];
              setPendingName((prev) => {
                const { [profile.id]: _dropped, ...rest } = prev;
                return rest;
              });
              if (next === undefined || next === profile.name) return;
              withPersist(
                renameControllerProfile({
                  id: profile.id,
                  name: next,
                }),
              );
            }}
          />
          <Toggle
            label="Enabled"
            value={profile.enabled}
            onChange={(value) =>
              withPersist(
                setControllerProfileEnabled({
                  id: profile.id,
                  enabled: value,
                }),
              )
            }
          />
          {!fixed && (
            <Button
              svg={Copy}
              variant="tertiary"
              className="text-sm"
              iconSize="sm"
              onClick={() => {
                navigator.clipboard
                  ?.writeText(controllerUrl)
                  .then(() => showToast("Controller link copied", "success"))
                  .catch(() =>
                    showToast("Couldn't copy that link", "error"),
                  );
              }}
            >
              Copy link
            </Button>
          )}
          {!fixed && (
            <Button
              svg={Trash2}
              variant="secondary"
              className="text-sm"
              iconSize="sm"
              onClick={() =>
                withPersist(removeControllerProfile(profile.id))
              }
            >
              Remove
            </Button>
          )}
        </div>

        <TextArea
          label="Description"
          description="Shown on the homepage when explanations are enabled."
          className="w-full"
          textareaClassName="min-h-20"
          value={pendingDescription[profile.id] ?? profile.description}
          placeholder={getDefaultControllerProfileDescription(profile.type)}
          onChange={(value) =>
            setPendingDescription((prev) => ({
              ...prev,
              [profile.id]: value,
            }))
          }
          onBlur={() => {
            const next = pendingDescription[profile.id];
            setPendingDescription((prev) => {
              const { [profile.id]: _dropped, ...rest } = prev;
              return rest;
            });
            if (next === undefined || next === profile.description) return;
            withPersist(
              setControllerProfileDescription({
                id: profile.id,
                description: next,
              }),
            );
          }}
        />

        <EntityIconPicker
          label={profile.name}
          value={getRenderableControllerHomeIcon(profile.homeIcon) ?? getLegacyControllerHomeIcon(
            profile.icon,
            profile.iconColor,
            profile.type,
            profile.order,
          )}
          fallbackIcon={getLegacyControllerHomeIcon(
            profile.icon,
            profile.iconColor,
            profile.type,
            profile.order,
          )}
          recommendedGroups={CONTROLLER_RECOMMENDED_ICON_GROUPS}
          onChange={(icon) =>
            withPersist(setControllerProfileHomeIcon({ id: profile.id, icon }))
          }
        />

        <section className="flex flex-col gap-2" aria-label={`${profile.name} assigned displays`}>
          <div className="flex flex-wrap items-center gap-3">
            <h4 className="text-sm font-semibold">Assigned displays</h4>
            <a
              href={displaysUrl}
              className="text-xs text-cyan-300 underline underline-offset-2 hover:text-cyan-200"
            >
              Configure displays
            </a>
          </div>
          {assignedOutputs.length === 0 ? (
            <p className="text-xs text-amber-300">
              This controller has no assigned displays. Assign one in Displays.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-2 text-xs text-gray-300">
              {assignedOutputs.map((output) => (
                <li key={output.id} className="rounded bg-white/10 px-2 py-1">
                  {output.name}{!output.enabled ? " � disabled" : ""}
                </li>
              ))}
            </ul>
          )}
          {!profile.enabled && (
            <p className="text-xs text-gray-400">
              This controller is disabled. Its display assignments stay saved.
            </p>
          )}
        </section>
      </li>
    );
  };

  return (
    <section className="flex w-full max-w-4xl flex-col gap-6">
      {!isLoaded && (
        <p role="status" className="text-sm text-gray-400">
          Loading this church&apos;s controllers...
        </p>
      )}
      <fieldset
        className="contents"
        disabled={!isLoaded}
        aria-busy={!isLoaded}
      >
      <div className="flex flex-col gap-1">
        <p className="text-sm text-gray-300">
          A controller is an operator surface with its own outlines and its own
          screens. Items added on a controller stay on its screens, so a second
          audience display can run completely different content.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold">Built-in</h3>
        <ul className="flex flex-col gap-4">
          {builtInProfiles.map(renderProfile)}
        </ul>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">Additional controllers</h3>
          <Button
            svg={Plus}
            variant="primary"
            className="text-sm"
            iconSize="sm"
            disabled={!isLoaded}
            onClick={addController}
          >
            Add controller
          </Button>
        </div>

        {auxProfiles.length === 0 && (
          <p className="rounded-md border border-dashed border-gray-600 px-3 py-6 text-center text-sm text-gray-400">
            No additional controllers yet. Add one to drive a second
            audience-facing screen with its own content.
          </p>
        )}

        <ul className="flex flex-col gap-4">
          {auxProfiles.map(renderProfile)}
        </ul>
      </div>
      </fieldset>
    </section>
  );
};

export default ControllerProfilesPanel;
