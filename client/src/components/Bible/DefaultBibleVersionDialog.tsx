import { useEffect, useRef, useState } from "react";
import Button from "../Button/Button";
import Modal from "../Modal/Modal";
import Select from "../Select/Select";
import { updateChurchDefaultBibleVersion } from "../../api/auth";
import { useChurchBibleVersion } from "../../context/churchBibleVersion";
import { useToast } from "../../context/toastContext";
import { showApiErrorToast } from "../../utils/apiErrorToast";
import { bibleVersions, resolveBibleVersion } from "../../utils/bibleVersions";

type DefaultBibleVersionDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const DefaultBibleVersionDialog = ({
  open,
  onOpenChange,
}: DefaultBibleVersionDialogProps) => {
  const churchBibleVersion = useChurchBibleVersion();
  const { showToast } = useToast();
  const [draftVersion, setDraftVersion] = useState(
    churchBibleVersion.defaultBibleVersion,
  );
  const [isSaving, setIsSaving] = useState(false);
  const selectionTouchedRef = useRef(false);
  const previousDialogRef = useRef({ open: false, scopeKey: "" });

  useEffect(() => {
    const dialogWasOpened = open && (
      !previousDialogRef.current.open ||
      previousDialogRef.current.scopeKey !== churchBibleVersion.scopeKey
    );
    previousDialogRef.current = {
      open,
      scopeKey: churchBibleVersion.scopeKey,
    };
    if (!open) return;

    if (dialogWasOpened) {
      selectionTouchedRef.current = false;
      setDraftVersion(churchBibleVersion.defaultBibleVersion);
      return;
    }

    if (
      churchBibleVersion.status === "ready" &&
      !selectionTouchedRef.current
    ) {
      setDraftVersion(churchBibleVersion.defaultBibleVersion);
    }
  }, [
    churchBibleVersion.defaultBibleVersion,
    churchBibleVersion.scopeKey,
    churchBibleVersion.status,
    open,
  ]);

  const save = async () => {
    const churchId = churchBibleVersion.churchId;
    const scopeKey = churchBibleVersion.scopeKey;
    const defaultBibleVersion = resolveBibleVersion(draftVersion);
    if (
      !churchId ||
      isSaving ||
      defaultBibleVersion === churchBibleVersion.defaultBibleVersion
    ) {
      return;
    }

    setIsSaving(true);
    try {
      const result = await updateChurchDefaultBibleVersion(
        churchId,
        defaultBibleVersion,
      );
      churchBibleVersion.adoptSavedVersion(churchId, scopeKey, result);
      showToast("Default Bible version saved.", "success");
      onOpenChange(false);
    } catch (error) {
      showApiErrorToast(
        showToast,
        error,
        "Could not save the default Bible version.",
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={() => onOpenChange(false)}
      title="Default Bible version"
      descriptionId="default-bible-version-description"
      size="sm"
      showCloseButton={false}
      contentPadding="p-5"
      contentClassName="flex flex-col gap-5 text-center sm:text-left"
      surfaceClassName="rounded-lg border border-gray-700 bg-gray-900 text-white"
      busy={isSaving}
    >
      <p
        id="default-bible-version-description"
        className="text-sm text-gray-300"
      >
        Choose the default Bible version for your church.
      </p>

      <Select
        label="Bible version"
        options={bibleVersions}
        value={draftVersion}
        onChange={(nextVersion) => {
          selectionTouchedRef.current = true;
          setDraftVersion(resolveBibleVersion(nextVersion));
        }}
        disabled={isSaving}
        className="w-full"
        labelClassName="text-center sm:text-left"
        selectClassName="w-full"
      />

      <p className="text-sm text-gray-300">
        This applies to new Scripture selections across your church. Existing
        Scripture items will not change.
      </p>
      {churchBibleVersion.status === "error" ? (
        <p className="text-sm text-amber-200" role="status">
          Could not refresh the saved default. Your current selection is still
          available.
        </p>
      ) : null}

      <div className="flex flex-row justify-center gap-2 sm:justify-end">
        <Button
          variant="tertiary"
          className="flex-1 justify-center sm:flex-none"
          disabled={isSaving}
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </Button>
        <Button
          variant="primary"
          className="flex-1 justify-center sm:flex-none"
          disabled={
            isSaving ||
            !churchBibleVersion.churchId ||
            resolveBibleVersion(draftVersion) ===
              churchBibleVersion.defaultBibleVersion
          }
          isLoading={isSaving}
          aria-label={isSaving ? "Saving default Bible version" : "Save default"}
          onClick={() => void save()}
        >
          {isSaving ? "Saving..." : "Save default"}
        </Button>
      </div>
    </Modal>
  );
};

export default DefaultBibleVersionDialog;
