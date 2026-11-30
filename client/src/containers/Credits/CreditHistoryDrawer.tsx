import {
  type FormEvent,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import Drawer from "../../components/Drawer";
import Button from "../../components/Button/Button";
import DeleteModal from "../../components/Modal/DeleteModal";
import Input from "../../components/Input/Input";
import TextArea from "../../components/TextArea/TextArea";
import { Pencil, Save, Search, Trash2, X } from "lucide-react";
import { useDispatch, useSelector } from "../../hooks";
import { RootState } from "../../store/store";
import {
  deleteCreditsHistoryEntry,
} from "../../store/creditsSlice";
import { ControllerInfoContext, globalDb } from "../../context/controllerInfo";
import { putCreditHistoryDoc, removeCreditHistoryDoc } from "../../utils/dbUtils";
import { getContentDatabaseSessionToken } from "../../utils/contentReplicationActivity";
import { cn } from "../../utils/cnHelper";
import { INLINE_EDIT_CONFIRM_ICON_COLOR } from "../../utils/inlineEdit";

type CreditHistoryDrawerProps = {
  isOpen: boolean;
  onClose: () => void;
  size?: "sm" | "md" | "lg" | "xl" | "full";
  position?: "left" | "right" | "top" | "bottom";
};

const CreditHistoryDrawer = ({ isOpen, onClose, size = "lg", position = "right" }: CreditHistoryDrawerProps) => {
  const dispatch = useDispatch();
  const { db } = useContext(ControllerInfoContext) ?? {};
  const creditsHistory = useSelector(
    (state: RootState) => state.undoable.present.credits.creditsHistory
  );
  const [headingToDelete, setHeadingToDelete] = useState<string | null>(null);
  const [editingDrafts, setEditingDrafts] = useState<Record<string, string>>({});
  const [editingHeading, setEditingHeading] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const editOwner = useRef<{ db: PouchDB.Database; session: symbol | null; lines: string[] } | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const entries = useMemo(
    () =>
      Object.entries(editingHeading && !Object.hasOwn(creditsHistory, editingHeading)
        ? { ...creditsHistory, [editingHeading]: [] }
        : creditsHistory)
        .sort(([a], [b]) => a.localeCompare(b))
        .filter(([heading, lines]) => {
          const q = searchQuery.trim().toLowerCase();
          if (!q) return true;
          if (heading.toLowerCase().includes(q)) return true;
          return lines.some((l) => l.toLowerCase().includes(q));
        }),
    [creditsHistory, editingHeading, searchQuery]
  );

  const handleDeleteConfirm = async () => {
    if (headingToDelete == null) return;
    dispatch(deleteCreditsHistoryEntry(headingToDelete));
    if (db) {
      removeCreditHistoryDoc(db, headingToDelete).catch(console.error);
    }
    setHeadingToDelete(null);
  };

  const handleSaveItem = useCallback(async (heading: string) => {
    const owner = editOwner.current;
    if (!owner || savingRef.current) return;
    const draft = editingDrafts[heading];
    const next = draft === undefined ? owner.lines : draft.split(/\n/).map(line => line.trim()).filter(Boolean);
    const canCommit = () => owner.db === globalDb &&
      getContentDatabaseSessionToken(owner.db.name) === owner.session;
    savingRef.current = true;
    setSaving(true);
    setSaveError(false);
    try {
      await putCreditHistoryDoc(owner.db, heading, next, owner.lines, canCommit);
      if (!canCommit()) return;
      setEditingDrafts(previous => {
        const updated = { ...previous };
        delete updated[heading];
        return updated;
      });
      setEditingHeading(null);
    } catch {
      if (canCommit()) setSaveError(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [editingDrafts]);

  const handleCancelEditItem = useCallback((headingKey: string) => {
    editOwner.current = null;
    setSaveError(false);
    setEditingDrafts((prev) => {
      const next = { ...prev };
      delete next[headingKey];
      return next;
    });
    setEditingHeading(null);
  }, []);

  return (
    <>
      <Drawer
        isOpen={isOpen}
        onClose={onClose}
        title="Credit history"
        position={position}
        size={size}
        contentClassName="overflow-auto flex-1 min-h-0 flex flex-col text-white"
      >
        <p className="text-sm text-gray-400 pb-2">Suggestions are based on your saved credits history (shared across outlines).</p>
        <div className="flex flex-col gap-2 p-2 shrink-0 border-b border-gray-700">
          <Input
            label="Search"
            className="flex-1 min-w-[120px]"
            value={searchQuery}
            onChange={(val) => setSearchQuery((val as string) ?? "")}
            placeholder="Search by heading or content..."
            hideLabel
            svgAction={searchQuery ? () => setSearchQuery("") : undefined}
            svg={searchQuery ? X : Search}
            svgActionAriaLabel={searchQuery ? "Clear search" : undefined}
          />
        </div>
        {entries.length === 0 ? (
          <p className="text-sm text-gray-400 p-2">
            {Object.keys(creditsHistory).length === 0
              ? "History is built as you save credits. Edit headings and lines in the credits list to grow suggestions per heading."
              : "No history entries match your search."}
          </p>
        ) : (
          <ul className="scrollbar-thin flex flex-col gap-2 overflow-y-auto flex-1 min-h-0 p-2">
            {entries.map(([heading, lines], index) => {
              const isEditing = editingHeading === heading;
              const draftText = editingDrafts[heading] ?? lines.join("\n");
              const effectiveLines =
                editingDrafts[heading] !== undefined
                  ? draftText
                    .split(/\n/)
                    .map((s) => s.trim())
                    .filter(Boolean)
                  : lines;
              const lineCount = effectiveLines.length;
              const rowBg = index % 2 === 0 ? "bg-gray-800" : "bg-gray-600";
              return (
                <li
                  key={heading}
                  className={cn(
                    "flex flex-col rounded-lg overflow-clip border border-gray-600 px-2 py-1.5 gap-1.5",
                    rowBg
                  )}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span
                      className="text-sm font-medium truncate"
                      title={heading}
                    >
                      {heading} - History
                    </span>
                    <span className="text-xs text-gray-400 shrink-0">
                      {lineCount} {lineCount === 1 ? "line" : "lines"}
                    </span>
                  </div>
                  {isEditing ? (
                    <TextArea
                      label="History lines"
                      hideLabel
                      value={draftText}
                      disabled={saving}
                      onChange={(eOrVal) => {
                        const s =
                          typeof eOrVal === "string"
                            ? eOrVal
                            : (eOrVal as FormEvent<HTMLTextAreaElement>)
                              .currentTarget.value;
                        setEditingDrafts((prev) => ({
                          ...prev,
                          [heading]: s,
                        }));
                      }}
                      autoResize
                      className="min-w-0"
                      textareaClassName="text-xs text-gray-300 bg-gray-900/50 border border-gray-600 rounded px-2 py-1 min-h-[2rem] resize-none"
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          handleCancelEditItem(heading);
                          return;
                        }
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveItem(heading);
                        }
                      }}
                    />
                  ) : (
                    <div className="text-xs text-gray-300 wrap-break-word min-w-0 flex flex-col gap-0.5">
                      {lines.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                  )}
                  {isEditing && saveError && <p role="status">Could not save history. Your edit is still here.</p>}
                  <div className="flex items-center justify-between gap-1">
                    {isEditing ? (
                      <>
                        <Button
                          variant="tertiary"
                          className="text-xs"
                          svg={Save}
                          padding="px-2 py-1"
                          color={INLINE_EDIT_CONFIRM_ICON_COLOR}
                          disabled={saving}
                          onClick={() => { void handleSaveItem(heading); }}
                        >
                          {saving ? "Saving..." : "Save"}
                        </Button>
                        <Button
                          variant="tertiary"
                          className="text-xs"
                          svg={X}
                          padding="px-2 py-1"
                          color="red"
                          onClick={() => handleCancelEditItem(heading)}
                        >
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="tertiary"
                          className="text-xs"
                          svg={Pencil}
                          padding="px-2 py-1"
                          color="#eab308"
                          onClick={() => {
                            if (!db) return;
                            editOwner.current = { db, session: getContentDatabaseSessionToken(db.name), lines };
                            setEditingDrafts(previous => ({ ...previous, [heading]: lines.join("\n") }));
                            setEditingHeading(heading);
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="tertiary"
                          className="text-xs shrink-0"
                          svg={Trash2}
                          padding="px-2 py-1"
                          color="red"
                          onClick={() => setHeadingToDelete(heading)}
                        />
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Drawer>
      <DeleteModal
        isOpen={headingToDelete != null}
        onClose={() => setHeadingToDelete(null)}
        onConfirm={handleDeleteConfirm}
        itemName={headingToDelete ? `${headingToDelete} – History` : undefined}
        title="Delete history entry"
        message={
          headingToDelete
            ? `Are you sure you want to delete the history for "${headingToDelete}"?`
            : "Are you sure you want to delete this history entry?"
        }
        warningMessage="This will remove all saved lines for this heading. You can build history again by saving credits for that heading."
      />
    </>
  );
};

export default CreditHistoryDrawer;
