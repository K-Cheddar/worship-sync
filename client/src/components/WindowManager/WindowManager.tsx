import { useElectronWindows } from "../../hooks/useElectronWindows";
import Button from "../Button/Button";
import RadioButton, { RadioGroup } from "../RadioButton/RadioButton";
import { useState, useEffect } from "react";
import { Focus } from "lucide-react";
import { getDisplayLabel } from "../../utils/displayUtils";
import { useToast } from "../../context/toastContext";
import { getWindowPlacementFailureMessage } from "../../utils/windowPlacementFeedback";
import type { WindowPlacementResult } from "../../types/electron";

const WindowManager = () => {
  const {
    isElectron,
    displays,
    windowStates,
    refreshDisplays,
    refreshWindowStates,
    openWindow,
    closeWindow,
    focusWindow,
    moveWindowToDisplay,
  } = useElectronWindows();
  const { showToast } = useToast();

  const [selectedProjectorDisplay, setSelectedProjectorDisplay] =
    useState<string>("");
  const [selectedMonitorDisplay, setSelectedMonitorDisplay] =
    useState<string>("");

  useEffect(() => {
    if (windowStates && displays.length > 0) {
      const projectorDisplayId =
        windowStates.displays?.projector?.actualDisplayId ??
        windowStates.displays?.projector?.displayId;
      const monitorDisplayId =
        windowStates.displays?.monitor?.actualDisplayId ??
        windowStates.displays?.monitor?.displayId;
      if (projectorDisplayId !== undefined) {
        setSelectedProjectorDisplay(
          projectorDisplayId.toString(),
        );
      }
      if (monitorDisplayId !== undefined) {
        setSelectedMonitorDisplay(
          monitorDisplayId.toString(),
        );
      }
    }
  }, [windowStates, displays]);

  if (!isElectron) {
    return null;
  }

  const handleProjectorDisplayChange = async (displayId: string) => {
    setSelectedProjectorDisplay(displayId);
    const result: WindowPlacementResult = await moveWindowToDisplay(
      "projector",
      parseInt(displayId),
    );
    const errorMessage = getWindowPlacementFailureMessage(result);
    if (errorMessage) showToast(errorMessage, "error");
  };

  const handleMonitorDisplayChange = async (displayId: string) => {
    setSelectedMonitorDisplay(displayId);
    const result: WindowPlacementResult = await moveWindowToDisplay(
      "monitor",
      parseInt(displayId),
    );
    const errorMessage = getWindowPlacementFailureMessage(result);
    if (errorMessage) showToast(errorMessage, "error");
  };

  return (
    <div className="p-4 bg-slate-100 dark:bg-slate-900 rounded-lg space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Window Management
        </h3>
        <Button
          variant="secondary"
          onClick={() => {
            refreshDisplays();
            refreshWindowStates();
          }}
        >
          Refresh
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Projector Window Controls */}
        <div className="p-4 bg-white dark:bg-slate-800 rounded-lg space-y-3">
          <h4 className="font-medium text-slate-900 dark:text-slate-100">
            Projector Window
          </h4>

          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-600 dark:text-slate-400">
              Status:
            </span>
            <span
              className={`text-sm font-medium ${
                windowStates?.displays?.projector?.isOpen
                  ? "text-green-600 dark:text-green-400"
                  : "text-red-600 dark:text-red-400"
              }`}
            >
              {windowStates?.displays?.projector?.status === "loading"
                ? "Opening"
                : windowStates?.displays?.projector?.status === "failed"
                  ? "Needs recovery"
                  : windowStates?.displays?.projector?.isOpen
                    ? "Open"
                    : "Closed"}
            </span>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Display:
            </label>
            <RadioGroup
              value={selectedProjectorDisplay}
              onValueChange={(id) => void handleProjectorDisplayChange(id)}
              className="flex flex-col gap-2 ml-2"
            >
              {displays.map((display, index) => (
                <RadioButton
                  key={display.id}
                  optionValue={display.id.toString()}
                  label={getDisplayLabel(display, index)}
                  disabled={!windowStates?.displays?.projector?.isOpen}
                />
              ))}
            </RadioGroup>
          </div>

          <div className="flex flex-col gap-2">
            {windowStates?.displays?.projector?.isOpen ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => closeWindow("projector")}
                  className="w-full"
                >
                  Close
                </Button>
                <Button
                  variant="secondary"
                  svg={Focus}
                  onClick={() => focusWindow("projector")}
                  className="w-full"
                >
                  Bring to Front
                </Button>
              </>
            ) : (
                <Button
                  variant="primary"
                  onClick={async () => {
                    if (!(await openWindow("projector"))) {
                      showToast("The projector window could not load. Choose Recover to try again.", "error");
                    }
                  }}
                className="w-full"
              >
                {windowStates?.displays?.projector?.status === "failed"
                  ? "Recover"
                  : "Open"}
              </Button>
            )}
          </div>
        </div>

        {/* Monitor Window Controls */}
        <div className="p-4 bg-white dark:bg-slate-800 rounded-lg space-y-3">
          <h4 className="font-medium text-slate-900 dark:text-slate-100">
            Stage Monitor Window
          </h4>

          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-600 dark:text-slate-400">
              Status:
            </span>
            <span
              className={`text-sm font-medium ${
                windowStates?.displays?.monitor?.isOpen
                  ? "text-green-600 dark:text-green-400"
                  : "text-red-600 dark:text-red-400"
              }`}
            >
              {windowStates?.displays?.monitor?.status === "loading"
                ? "Opening"
                : windowStates?.displays?.monitor?.status === "failed"
                  ? "Needs recovery"
                  : windowStates?.displays?.monitor?.isOpen
                    ? "Open"
                    : "Closed"}
            </span>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Display:
            </label>
            <RadioGroup
              value={selectedMonitorDisplay}
              onValueChange={(id) => void handleMonitorDisplayChange(id)}
              className="flex flex-col gap-2 ml-2"
            >
              {displays.map((display, index) => (
                <RadioButton
                  key={display.id}
                  optionValue={display.id.toString()}
                  label={getDisplayLabel(display, index)}
                  disabled={!windowStates?.displays?.monitor?.isOpen}
                />
              ))}
            </RadioGroup>
          </div>

          <div className="flex flex-col gap-2">
            {windowStates?.displays?.monitor?.isOpen ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => closeWindow("monitor")}
                  className="w-full"
                >
                  Close
                </Button>
                <Button
                  variant="secondary"
                  svg={Focus}
                  onClick={() => focusWindow("monitor")}
                  className="w-full"
                >
                  Bring to Front
                </Button>
              </>
            ) : (
                <Button
                  variant="primary"
                  onClick={async () => {
                    if (!(await openWindow("monitor"))) {
                      showToast("The monitor window could not load. Choose Recover to try again.", "error");
                    }
                  }}
                className="w-full"
              >
                {windowStates?.displays?.monitor?.status === "failed"
                  ? "Recover"
                  : "Open"}
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="text-xs text-slate-500 dark:text-slate-400">
        Windows will automatically open when the app starts and remember their
        position and display assignment.
      </div>
    </div>
  );
};

export default WindowManager;
