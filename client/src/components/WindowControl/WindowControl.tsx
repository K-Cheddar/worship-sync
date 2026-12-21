import { useElectronWindows } from "../../hooks/useElectronWindows";
import { getElectronWindowState } from "../../utils/isElectronDisplayWindowOpen";
import Button from "../Button/Button";
import RadioButton, { RadioGroup } from "../RadioButton/RadioButton";
import { useState, useEffect } from "react";
import { Focus, LucideIcon } from "lucide-react";
import cn from "classnames";
import type { WindowPlacementResult, WindowType } from "../../types/electron";
import { getDisplayLabel } from "../../utils/displayUtils";
import { useToast } from "../../context/toastContext";
import { getWindowPlacementFailureMessage } from "../../utils/windowPlacementFeedback";

interface WindowControlProps {
  windowType: WindowType;
  title: string;
  icon: LucideIcon;
  onOpen: () => Promise<boolean | void>;
  onClose: () => Promise<boolean | void>;
  onFocus: () => Promise<boolean | void>;
  className?: string;
}

const WindowControl = ({
  windowType,
  title,
  icon: Icon,
  onOpen,
  onClose,
  onFocus,
  className,
}: WindowControlProps) => {
  const {
    displays,
    windowStates,
    refreshWindowStates,
    moveWindowToDisplay,
    setDisplayPreference,
  } = useElectronWindows();
  const { showToast } = useToast();

  const [selectedDisplay, setSelectedDisplay] = useState<string>("");

  // Keyed by window key, so one control serves any display output rather than
  // just the original projector/monitor pair.
  const windowState = getElectronWindowState(windowStates, windowType);
  const isOpen = windowState?.isOpen ?? false;

  useEffect(() => {
    const displayId = windowState?.actualDisplayId ?? windowState?.displayId;
    if (displayId !== undefined && displays.length > 0) {
      setSelectedDisplay(displayId.toString());
    }
  }, [windowState, displays]);

  const handleDisplayChange = async (displayId: string) => {
    setSelectedDisplay(displayId);
    const displayIdNum = parseInt(displayId);

    if (isOpen) {
      // Window is open, move it to the selected display
      const result: WindowPlacementResult = await moveWindowToDisplay(
        windowType,
        displayIdNum,
      );
      const errorMessage = getWindowPlacementFailureMessage(result);
      if (errorMessage) showToast(errorMessage, "error");
    } else {
      // Window is closed, save the preference for when it opens
      const saved = await setDisplayPreference(windowType, displayIdNum);
      if (!saved) {
        showToast(
          "That display is no longer available. Refresh the display list and try again.",
          "error",
        );
      }
    }
    await refreshWindowStates();
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-3 bg-gray-800 rounded-lg p-4",
        className,
      )}
    >
      <div className="flex items-center gap-2 mb-2">
        <Icon className="size-5 text-white" />
        <h3 className="text-lg font-semibold text-white">{title}</h3>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-300">Status:</span>
        <span
          className={cn(
            "text-sm font-medium",
            isOpen ? "text-green-400" : "text-red-400",
          )}
        >
          {windowState?.status === "loading"
            ? "Opening"
            : windowState?.status === "failed"
              ? "Needs recovery"
              : isOpen
                ? "Open"
                : "Closed"}
        </span>
      </div>

      <div className="flex flex-col gap-2">
        <label className="text-sm font-medium text-gray-300">Display:</label>
        <RadioGroup
          value={selectedDisplay}
          onValueChange={(id) => void handleDisplayChange(id)}
          className="flex flex-col gap-2 ml-2"
        >
          {displays.map((display, index) => (
            <RadioButton
              key={display.id}
              optionValue={display.id.toString()}
              label={getDisplayLabel(display, index)}
              disabled={!isOpen}
            />
          ))}
        </RadioGroup>
      </div>

      <div className="flex flex-col gap-2 mt-2">
        {isOpen ? (
          <>
            <Button
              variant="secondary"
              onClick={async () => {
                await onClose();
                await refreshWindowStates();
              }}
              className="w-full"
            >
              Close
            </Button>
            <Button
              variant="tertiary"
              svg={Focus}
              onClick={onFocus}
              className="w-full"
            >
              Bring to Front
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            onClick={async () => {
              const opened = await onOpen();
              if (opened === false) {
                showToast(
                  "The display window could not load. Choose Recover to try again.",
                  "error",
                );
              }
              await refreshWindowStates();
            }}
            className="w-full"
          >
            {windowState?.status === "failed" ? "Recover" : "Open"}
          </Button>
        )}
      </div>
    </div>
  );
};

export default WindowControl;
