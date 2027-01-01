import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, Check, Plus, Settings2 } from "lucide-react";
import BibleSection from "../../containers/Bible/BibleSection";
import Button from "../../components/Button/Button";
import Input from "../../components/Input/Input";
import Select from "../../components/Select/Select";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/Popover";
import { bibleVersions } from "../../utils/bibleVersions";
import { bibleStructure } from "../../utils/bibleStructure";
import {
  parseBibleReference,
  parseBibleReferenceExplicitVersion,
} from "../../integrations/servicePlanning/parseBibleReference";
import { parseBibleSearchReference } from "../../utils/bibleReferenceParser";
import { getBibleImportDisplayName } from "../../utils/servicePlanningBibleImport";
import type { ServicePlanScriptureReference } from "../../types/servicePlan";
import { useChurchBibleVersion } from "../../context/churchBibleVersion";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useContext } from "react";
import { canEditChurchDefaultBibleVersion } from "../../utils/accessTiers";
import DefaultBibleVersionDialog from "../../components/Bible/DefaultBibleVersionDialog";
import { normalizeBibleVersion, resolveBibleVersion } from "../../utils/bibleVersions";

const FIELD_LABEL_CLASS = "text-neutral-100";

const getReferenceText = (book: string, chapter: string, startVerse: string, endVerse: string) => {
  if (!book || !chapter) return "";
  const verseRange = startVerse
    ? `:${startVerse}${endVerse && endVerse !== startVerse ? `-${endVerse}` : ""}`
    : "";
  return `${book} ${chapter}${verseRange}`;
};

export const SERVICE_PLAN_SCRIPTURE_ICON_CLASS = "text-violet-300";

type ServicePlanScripturePopoverProps = {
  disabled?: boolean;
  initialScriptureRef?: ServicePlanScriptureReference;
  onSelect: (
    scriptureRef: ServicePlanScriptureReference,
  ) => void | Promise<void>;
  /** Controlled open. When set, pair with `onOpenChange` and optionally `anchor`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Use the anchor as a clickable trigger instead of a passive anchor. */
  trigger?: boolean;
  /**
   * When provided (controlled mode), the built-in "Add scripture" trigger is
   * omitted and this node is used as the popover anchor — typically the row's
   * Add menu button.
   */
  anchor?: ReactNode;
  /** Render inside a parent workspace instead of as a floating card. */
  inline?: boolean;
};

/**
 * Compact popover to attach a scripture reference to a plan element.
 * Kept separate from the song library modal — scripture only needs a
 * reference + version, not a full library browser.
 *
 * Supports a standalone trigger (tests / legacy) or a controlled open state
 * anchored to a parent control (the element-row Add menu).
 */
const ServicePlanScripturePopover = ({
  disabled = false,
  initialScriptureRef,
  onSelect,
  open: openProp,
  onOpenChange,
  anchor,
  inline = false,
  trigger = false,
}: ServicePlanScripturePopoverProps) => {
  const isControlled = openProp !== undefined;
  const globalInfo = useContext(GlobalInfoContext);
  const churchBibleVersion = useChurchBibleVersion();
  const defaultBibleVersion = churchBibleVersion.defaultBibleVersion;
  const refreshChurchBibleVersion = churchBibleVersion.refresh;
  const defaultBibleVersionRef = useRef(defaultBibleVersion);
  defaultBibleVersionRef.current = defaultBibleVersion;
  const canEditChurchBibleDefault = canEditChurchDefaultBibleVersion({
    loginState: globalInfo?.loginState,
    sessionKind: globalInfo?.sessionKind,
    role: globalInfo?.role,
    controllerAccess: globalInfo?.controllerAccess ?? globalInfo?.access,
    canEditServices: globalInfo?.canEditServices,
  });
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = isControlled ? openProp : uncontrolledOpen;
  const setOpen = onOpenChange ?? setUncontrolledOpen;
  const [reference, setReference] = useState("");
  const [version, setVersion] = useState(defaultBibleVersion);
  const [defaultVersionDialogOpen, setDefaultVersionDialogOpen] = useState(false);
  const [bookIndex, setBookIndex] = useState(0);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [startVerseIndex, setStartVerseIndex] = useState(0);
  const [endVerseIndex, setEndVerseIndex] = useState(0);
  const [isAttaching, setIsAttaching] = useState(false);
  const versionTouchedRef = useRef(false);
  const isEditing = Boolean(initialScriptureRef);

  useEffect(() => {
    if (!open) return;
    versionTouchedRef.current = false;
    if (!initialScriptureRef) {
      setReference("");
      setVersion(defaultBibleVersionRef.current);
      setBookIndex(0);
      setChapterIndex(0);
      setStartVerseIndex(0);
      setEndVerseIndex(0);
      return;
    }
    const verseSuffix = initialScriptureRef.verseRange
      ? `:${initialScriptureRef.verseRange}`
      : "";
    setReference(`${initialScriptureRef.book} ${initialScriptureRef.chapter}${verseSuffix}`);
    setVersion(
      normalizeBibleVersion(initialScriptureRef.version) ||
        defaultBibleVersionRef.current,
    );
    const [start = "", end = start] = initialScriptureRef.verseRange.split("-");
    const nextBookIndex = bibleStructure.books.findIndex((item) => item.name === initialScriptureRef.book);
    const nextChapterIndex = bibleStructure.books[nextBookIndex]?.chapters.findIndex((item) => item.name === initialScriptureRef.chapter) ?? 0;
    setBookIndex(Math.max(0, nextBookIndex));
    setChapterIndex(Math.max(0, nextChapterIndex));
    setStartVerseIndex(Math.max(0, Number(start) - 1));
    setEndVerseIndex(Math.max(0, Number(end) - 1));
  }, [churchBibleVersion.scopeKey, initialScriptureRef, open]);

  useEffect(() => {
    if (!open) return;
    void refreshChurchBibleVersion();
  }, [open, refreshChurchBibleVersion]);

  useEffect(() => {
    if (
      open &&
      !normalizeBibleVersion(initialScriptureRef?.version) &&
      !versionTouchedRef.current
    ) {
      setVersion(defaultBibleVersion);
    }
  }, [
    defaultBibleVersion,
    initialScriptureRef?.version,
    open,
  ]);

  const parsedReference = useMemo(
    () => (reference.trim()
      ? parseBibleReference(reference.trim(), version)
      : null),
    [reference, version],
  );

  const syncPickerFromReference = (nextReference: string) => {
    const nextParsedReference = nextReference.trim()
      ? parseBibleReference(
          nextReference.trim(),
          version,
        )
      : null;
    if (!nextParsedReference) return;

    const [start = "", end = start] = nextParsedReference.verseRange.split("-");
    const nextBookIndex = bibleStructure.books.findIndex((item) => item.name === nextParsedReference.book);
    const nextChapterIndex = bibleStructure.books[nextBookIndex]?.chapters.findIndex((item) => item.name === nextParsedReference.chapter) ?? -1;
    if (nextBookIndex === -1 || nextChapterIndex === -1) return;
    setBookIndex(nextBookIndex);
    setChapterIndex(nextChapterIndex);
    setStartVerseIndex(Math.max(0, Number(start) - 1));
    setEndVerseIndex(Math.max(0, Number(end) - 1));
    const explicitReference = nextReference.trim()
      ? parseBibleReferenceExplicitVersion(nextReference.trim())
      : null;
    if (explicitReference?.version) {
      versionTouchedRef.current = true;
      setVersion(resolveBibleVersion(explicitReference.version));
    }
  };

  const selectedBook = bibleStructure.books[bookIndex];
  const selectedChapter = selectedBook?.chapters[chapterIndex];
  const selectedVerses = selectedChapter?.verses || [];
  const searchValues = useMemo(
    () => (reference.trim() ? parseBibleSearchReference(reference.trim()) : null),
    [reference],
  );

  const reset = () => {
    setReference("");
    versionTouchedRef.current = false;
    setVersion(defaultBibleVersion);
    setBookIndex(0);
    setChapterIndex(0);
    setStartVerseIndex(0);
    setEndVerseIndex(0);
  };

  const updatePickerReference = (
    nextBookIndex: number,
    nextChapterIndex: number,
    nextStartVerseIndex: number,
    nextEndVerseIndex: number,
  ) => {
    const nextBook = bibleStructure.books[nextBookIndex];
    const nextChapter = nextBook?.chapters[nextChapterIndex];
    const nextVerses = nextChapter?.verses || [];
    setReference(getReferenceText(
      nextBook?.name || "",
      nextChapter?.name || "",
      nextVerses[nextStartVerseIndex]?.name || "",
      nextVerses[nextEndVerseIndex]?.name || "",
    ));
  };

  const handleAttach = async () => {
    if (!parsedReference || isAttaching) return;
    const shouldResolvePendingDefault =
      !isEditing &&
      !versionTouchedRef.current &&
      churchBibleVersion.status === "loading";
    setIsAttaching(true);
    try {
      const selectedVersion = shouldResolvePendingDefault
        ? resolveBibleVersion(await refreshChurchBibleVersion())
        : resolveBibleVersion(version);
      if (shouldResolvePendingDefault) setVersion(selectedVersion);
      const upperVersion = selectedVersion.toUpperCase();
      await onSelect({
        label: getBibleImportDisplayName(parsedReference, upperVersion),
        book: parsedReference.book,
        chapter: parsedReference.chapter,
        verseRange: parsedReference.verseRange,
        version: upperVersion,
      });
      reset();
      setOpen(false);
    } finally {
      setIsAttaching(false);
    }
  };

  const actionLabel = isEditing ? "Update scripture" : "Attach scripture";
  const pendingActionLabel = isEditing
    ? "Updating scripture..."
    : "Attaching scripture...";
  const showBuiltInTrigger = !isControlled && !anchor;

  return (
    <>
    <Popover
      // Modal on purpose. This usually opens from the row's Add menu, and a
      // non-modal popover treats that menu's focus handling as it closes as an
      // interaction outside itself — dismissing the form before the operator
      // can type a reference. Modal traps focus (landing in the reference
      // field, which is where they want it) while still closing on Escape or a
      // click outside.
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      {showBuiltInTrigger ? (
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="tertiary"
            svg={Plus}
            iconSize="sm"
            disabled={disabled}
            isSelected={open}
            aria-expanded={open}
            aria-haspopup="dialog"
          >
            Add scripture
          </Button>
        </PopoverTrigger>
      ) : null}
      {anchor ? (
        trigger ? <PopoverTrigger asChild>{anchor}</PopoverTrigger> : <PopoverAnchor asChild>{anchor}</PopoverAnchor>
      ) : null}
      <PopoverContent
        align="start"
        sideOffset={8}
        portal={!inline}
        staticContent={inline}
        className={inline
          ? "flex h-full min-h-0 w-full flex-1 border-0 bg-transparent p-0 text-white shadow-none"
          : "max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto border border-gray-700 bg-gray-900 p-3 text-white shadow-xl"}
        {...(!inline
          ? {
              onFocusOutside: (event: Event) => {
                if (defaultVersionDialogOpen) event.preventDefault();
              },
              onInteractOutside: (event: Event) => {
                if (defaultVersionDialogOpen) event.preventDefault();
              },
            }
          : {})}
      >
        <div className={inline
          ? "flex h-full min-h-0 flex-1 flex-col gap-3 text-left"
          : "flex min-h-0 flex-col gap-3 text-left"}
        >
          <div className="flex min-w-0 items-end gap-1">
            <Select
              label="Version"
              labelClassName={FIELD_LABEL_CLASS}
              value={version}
              onChange={(nextVersion) => {
                versionTouchedRef.current = true;
                setVersion(resolveBibleVersion(nextVersion));
              }}
              options={bibleVersions}
              className="min-w-0 flex-1"
            />
            {canEditChurchBibleDefault ? (
              <Button
                type="button"
                variant="tertiary"
                svg={Settings2}
                iconSize="sm"
                controlSize="compact"
                padding="p-1.5"
                aria-label="Set default Bible version"
                title="Set default Bible version"
                onClick={() => setDefaultVersionDialogOpen(true)}
              />
            ) : null}
          </div>
          <Input
            label="Scripture reference"
            labelClassName={FIELD_LABEL_CLASS}
            placeholder="e.g. John 3:16-18"
            value={reference}
            autoFocus
            onChange={(value) => {
              const nextReference = String(value);
              setReference(nextReference);
              syncPickerFromReference(nextReference);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && parsedReference) {
                event.preventDefault();
                void handleAttach();
              }
            }}
          />
          <div
            className={`grid h-72 min-h-0 ${inline ? "flex-1" : "shrink-0"} grid-cols-[minmax(0,1.8fr)_repeat(3,minmax(0,1fr))] gap-2 overflow-hidden`}
            aria-label="Browse scripture passage"
          >
            <BibleSection
              initialList={bibleStructure.books}
              setValue={setBookIndex}
              onSelect={(nextBookIndex) => {
                setChapterIndex(0);
                setStartVerseIndex(0);
                setEndVerseIndex(0);
                updatePickerReference(nextBookIndex, 0, 0, 0);
              }}
              value={bookIndex}
              type="book"
              searchValue={searchValues?.book || ""}
            />
            <BibleSection
              initialList={selectedBook?.chapters || []}
              setValue={setChapterIndex}
              onSelect={(nextChapterIndex) => {
                setStartVerseIndex(0);
                setEndVerseIndex(0);
                updatePickerReference(bookIndex, nextChapterIndex, 0, 0);
              }}
              value={chapterIndex}
              type="chapter"
              searchValue={searchValues?.chapter || ""}
            />
            <BibleSection
              initialList={selectedVerses}
              setValue={setStartVerseIndex}
              onSelect={(nextStartVerseIndex) => {
                const nextEndVerseIndex = Math.max(endVerseIndex, nextStartVerseIndex);
                setEndVerseIndex(nextEndVerseIndex);
                updatePickerReference(bookIndex, chapterIndex, nextStartVerseIndex, nextEndVerseIndex);
              }}
              value={startVerseIndex}
              type="verse"
              label="Start"
              searchValue={searchValues?.startVerse || ""}
            />
            <BibleSection
              initialList={selectedVerses}
              setValue={setEndVerseIndex}
              onSelect={(nextEndVerseIndex) =>
                updatePickerReference(bookIndex, chapterIndex, startVerseIndex, nextEndVerseIndex)
              }
              value={endVerseIndex}
              type="verse"
              label="End"
              min={startVerseIndex}
              searchValue={searchValues?.endVerse || ""}
            />
          </div>
          {reference.trim() && !parsedReference ? (
            <p className="text-sm text-amber-200" role="status">
              That doesn&apos;t look like a scripture reference yet — try
              something like &ldquo;John 3:16-18&rdquo;.
            </p>
          ) : null}
          {parsedReference ? (
            <p className="flex items-center gap-2 text-sm text-gray-300">
              <BookOpen
                className={`size-4 shrink-0 ${SERVICE_PLAN_SCRIPTURE_ICON_CLASS}`}
                aria-hidden
              />
              {getBibleImportDisplayName(
                parsedReference,
                resolveBibleVersion(version).toUpperCase(),
              )}
            </p>
          ) : null}
          <Button
            type="button"
            variant="cta"
            svg={isEditing ? Check : undefined}
            color={isEditing ? "#22d3ee" : undefined}
            className="w-full justify-center"
            disabled={!parsedReference || isAttaching}
            isLoading={isAttaching}
            onClick={() => void handleAttach()}
          >
            {isAttaching ? pendingActionLabel : actionLabel}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
    {canEditChurchBibleDefault ? (
      <DefaultBibleVersionDialog
        open={defaultVersionDialogOpen}
        onOpenChange={setDefaultVersionDialogOpen}
      />
    ) : null}
    </>
  );
};

export default ServicePlanScripturePopover;
