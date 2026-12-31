import { Arrangment } from "../../types";
import { Pencil } from "lucide-react";
import { Check } from "lucide-react";
import { Trash2 } from "lucide-react";
import { Copy } from "lucide-react";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import Button from "../../components/Button/Button";
import Input from "../../components/Input/Input";
import generateRandomId from "../../utils/generateRandomId";
import { cn } from "../../utils/cnHelper";
import Modal from "../../components/Modal/Modal";
import {
  INLINE_EDIT_CONFIRM_ICON_COLOR,
  handleInlineTextInputKeyDown,
} from "../../utils/inlineEdit";

type ArrangementProps = {
  arrangement: Arrangment;
  setLocalArrangements: React.Dispatch<React.SetStateAction<Arrangment[]>>;
  localArrangements: Arrangment[];
  setSelectedArrangement: (arrangementId?: string | null) => void;
  index: number;
  isSelected: boolean;
  isDefault?: boolean;
  onSetDefault?: () => void;
  disabled?: boolean;
};

const Arrangement = ({
  arrangement,
  setLocalArrangements,
  localArrangements,
  setSelectedArrangement,
  index,
  isSelected,
  isDefault = false,
  onSetDefault,
  disabled = false,
}: ArrangementProps) => {
  const [isEditMode, setIsEditMode] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [value, setValue] = useState(arrangement.name);

  useEffect(() => {
    if (!isEditMode) {
      setValue(arrangement.name);
    }
  }, [arrangement.name, isEditMode]);

  const handleSave = () => {
    if (disabled) return;
    const nextName = value.trim();
    if (!nextName) return;
    const copiedArrangements = [...localArrangements];
    const targetIndex = copiedArrangements.findIndex(({ id }) => id === arrangement.id);
    const resolvedIndex = targetIndex !== -1 ? targetIndex : index;
    if (!copiedArrangements[resolvedIndex]) {
      setIsEditMode(false);
      return;
    }
    const updatedArrangement = { ...arrangement, name: nextName };
    copiedArrangements[resolvedIndex] = updatedArrangement;
    setLocalArrangements(copiedArrangements);
    setIsEditMode(false);
  };

  const handleCancel = () => {
    setValue(arrangement.name);
    setIsEditMode(false);
  };

  const handleDelete = () => {
    if (disabled) return;
    const copiedArrangements = [...localArrangements].filter(
      (item, i) => arrangement.id ? item.id !== arrangement.id : i !== index,
    );
    setLocalArrangements(copiedArrangements);
    setIsDeleteConfirmOpen(false);
  };

  return (
    <>
      <li
        className={cn(
          "flex flex-col items-stretch rounded-md border-2 p-1 transition-colors",
          isSelected
            ? "border-cyan-400 bg-cyan-950/25 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.45)]"
            : "border-black/25 bg-gray-900 hover:border-white/30",
        )}
      >
        <div className="flex items-center justify-between w-full px-2 bg-black rounded-t-sm">
          <span className="text-xs text-gray-300">
            {isDefault ? "Default arrangement" : isSelected ? "Editing" : ""}
          </span>
          <div className="flex justify-end">
          {isEditMode && (
            <Button variant="tertiary" svg={X} aria-label={`Cancel renaming ${arrangement.name}`} disabled={disabled} onClick={handleCancel} />
          )}
          <Button
            svg={isEditMode ? Check : Pencil}
            aria-label={isEditMode ? `Save arrangement name for ${arrangement.name}` : `Rename ${arrangement.name}`}
            title={isEditMode ? "Save arrangement name" : "Rename arrangement"}
            color={isEditMode ? INLINE_EDIT_CONFIRM_ICON_COLOR : undefined}
            disabled={disabled || (isEditMode && !value.trim())}
            onClick={() => {
              if (isEditMode) {
                handleSave();
              } else {
                setValue(arrangement.name);
                setIsEditMode(true);
              }
            }}
            variant="tertiary"
          />
          <Button
            svg={Copy}
            aria-label={`Duplicate ${arrangement.name}`}
            title="Duplicate arrangement"
            variant="tertiary"
            disabled={disabled}
            onClick={() => {
              const copiedArrangements = [...localArrangements];

              const newArrangement = {
                ...arrangement,
                name: arrangement.name + " copy",
                id: generateRandomId(),
                formattedLyrics: arrangement.formattedLyrics.map((section) => ({
                  ...section,
                })),
                songOrder: arrangement.songOrder.map((section) => ({
                  ...section,
                })),
                slides: arrangement.slides.map((slide) => ({
                  ...slide,
                  boxes: slide.boxes.map((box) => ({ ...box })),
                })),
              };
              copiedArrangements.push(newArrangement);
              setLocalArrangements(copiedArrangements);
              setSelectedArrangement(newArrangement.id);
            }}
          />
          {index !== 0 && (
            <Button
              svg={Trash2}
              aria-label={`Delete ${arrangement.name}`}
              title="Delete arrangement"
              variant="tertiary"
              disabled={disabled}
              onClick={() => setIsDeleteConfirmOpen(true)}
            />
          )}
          </div>
        </div>
        {isEditMode ? (
          <Input
            value={value}
            onChange={(value) => setValue(value as string)}
            label="Arrangement name"
            className="text-sm"
            data-ignore-undo="true"
            spellCheck
            autoCorrect="off"
            autoFocus
            onFocus={(event) => {
              event.currentTarget.select();
            }}
            onKeyDown={(e) =>
              handleInlineTextInputKeyDown(e, {
                onSave: handleSave,
                onCancel: handleCancel,
              })
            }
          />
        ) : (
          <Button
            variant="tertiary"
            className={`mt-1 w-full justify-center rounded-b-sm px-2 py-1 ${isSelected ? "text-cyan-200" : ""
              }`}
            onClick={() => setSelectedArrangement(arrangement.id)}
          >
              <p className="min-w-0 text-center wrap-break-word whitespace-normal w-full line-clamp-3">{arrangement.name}</p>
          </Button>
        )}
        {!isDefault && onSetDefault ? (
          <Button
            type="button"
            variant="tertiary"
            className="mt-1 min-h-10 justify-center text-xs"
            disabled={disabled}
            onClick={onSetDefault}
          >
            Set as default
          </Button>
        ) : null}
      </li>
      <Modal
        isOpen={isDeleteConfirmOpen}
        onClose={() => setIsDeleteConfirmOpen(false)}
        title="Delete arrangement?"
        size="sm"
      >
        <p className="mb-4 text-sm text-gray-200">
          “{arrangement.name}” and its song order will be removed from this song.
          The song’s other arrangements will stay unchanged.
        </p>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setIsDeleteConfirmOpen(false)}>Keep arrangement</Button>
          <Button variant="destructive" disabled={disabled} onClick={handleDelete}>Delete arrangement</Button>
        </div>
      </Modal>
    </>
  );
};

export default Arrangement;
