import Button from "../../components/Button/Button";
import { Trash2 } from "lucide-react";
import { Grip } from "lucide-react";
import { Eye } from "lucide-react";
import { EyeOff } from "lucide-react";
import { useDispatch } from "../../hooks";
import { cn } from "../../utils/cnHelper";
import gsap from "gsap";

import { CreditsInfo, DBCredit } from "../../types";
import { CSS } from "@dnd-kit/utilities";
import { useSortable } from "@dnd-kit/sortable";
import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  memo,
} from "react";
import { useGSAP } from "@gsap/react";
import { removeSavedCredit, updateCredit } from "../../store/creditsSlice";
import store, { broadcastCreditsUpdate, type RootState } from "../../store/store";
import { ControllerInfoContext, globalDb } from "../../context/controllerInfo";
import { getContentDatabaseSessionToken } from "../../utils/contentReplicationActivity";
import { CreditDraftConflict, persistStarterCreditRows, putCreditDoc } from "../../utils/dbUtils";
import { flushCreditsHistoryFromSavedRow } from "../../utils/creditsHistoryFlush";
import Input from "../../components/Input/Input";
import { saveCreditOrder } from "../../utils/saveCreditOrder";
import CreditHistoryTextArea from "./CreditHistoryTextArea";
import {
  creditRowSelectedClass,
  creditRowUnselectedClass,
} from "../Overlays/overlayRowStyles";

const AUTOSAVE_DELAY_MS = 200;

type EditableFields = Pick<CreditsInfo, "heading" | "text" | "hidden">;
type Draft = {
  fields: Partial<EditableFields>;
  baseline: CreditsInfo;
  starter?: CreditsInfo[];
  contentRevision?: number;
  finalizedContentRevision?: number;
};
type RetainedDraft = { session: symbol | null; outlineId?: string; draft: Draft };
type EditingSession = {
  heading: string;
  text: string;
  currentHeading: string;
  currentText: string;
  dirty: boolean;
};
const retainedDrafts = new WeakMap<PouchDB.Database, Map<string, RetainedDraft>>();

export function getUnlistedCreditDrafts(db: PouchDB.Database | undefined, outlineId: string | undefined, list: CreditsInfo[]) {
  if (!db || globalDb !== db) return [];
  const drafts = retainedDrafts.get(db);
  if (!drafts?.size) return [];
  const session = getContentDatabaseSessionToken(db.name);
  const ids = new Set(list.map(credit => credit.id));
  return [...drafts.values()].flatMap(entry =>
    entry.session === session && entry.outlineId === outlineId && !ids.has(entry.draft.baseline.id)
      ? [{ ...entry.draft.baseline, ...entry.draft.fields }]
      : []);
}

export function dismissCreditDraft(db: PouchDB.Database | undefined, outlineId: string | undefined, id: string) {
  if (db && globalDb === db) retainedDrafts.get(db)?.delete(JSON.stringify([outlineId, id]));
}

type CreditProps = CreditsInfo & {
  /** Active service outline id for scoped Pouch docs. */
  outlineId: string | undefined;
  initialList: string[];
  onSelectCredit: (id: string) => void;
  selectedCreditId: string;
  /** History lines from saved credits history, used for suggestions. */
  historyLines: string[];
  /** Remove a line from history everywhere (all headings). */
  onRemoveHistoryLine?: (line: string) => void;
  readOnly?: boolean;
};

const Credit = ({
  heading,
  text,
  id,
  outlineId,
  initialList: _initialList,
  hidden,
  onSelectCredit,
  selectedCreditId,
  historyLines,
  onRemoveHistoryLine,
  readOnly = false,
  db,
}: CreditProps & { db?: PouchDB.Database }) => {
  const dispatch = useDispatch();

  const session = db ? getContentDatabaseSessionToken(db.name) : null;
  const draftKey = JSON.stringify([outlineId, id]);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const canCommit = useCallback(() => Boolean(db && globalDb === db &&
    getContentDatabaseSessionToken(db.name) === session && !readOnlyRef.current), [db, session]);
  const [isDeleting, setIsDeleting] = useState(false);
  const creditRef = useRef<HTMLLIElement | null>(null);
  const retained = db ? retainedDrafts.get(db)?.get(draftKey) : undefined;
  const initialDraft = retained?.session === session ? retained?.draft : undefined;
  const pending = useRef<Draft | undefined>(initialDraft);
  const [focus, setFocus] = useState<Pick<EditableFields, "heading" | "text">>();
  const [fields, setFields] = useState(initialDraft?.fields ?? {});
  const [saveError, setSaveError] = useState<"save" | "conflict" | "remove" | null>(initialDraft ? "save" : null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef(false);
  const mounted = useRef(false);
  const contentRevision = useRef(initialDraft?.contentRevision ?? 0);
  const finalizedContentRevision = useRef(initialDraft?.finalizedContentRevision);
  const savedContentRevision = useRef<number | undefined>(undefined);
  const savedRow = useRef<DBCredit | undefined>(undefined);
  const historyFlushRevision = useRef<number | undefined>(undefined);
  const editingSession = useRef<EditingSession | undefined>(undefined);

  const retain = useCallback((draft: Draft | undefined) => {
    if (!db || !canCommit()) return;
    const drafts = retainedDrafts.get(db) ?? new Map<string, RetainedDraft>();
    if (draft) drafts.set(draftKey, { session, outlineId, draft });
    else drafts.delete(draftKey);
    retainedDrafts.set(db, drafts);
  }, [db, draftKey, canCommit, outlineId, session]);

  const attemptHistoryFlush = useCallback(() => {
    const revision = finalizedContentRevision.current;
    const row = savedRow.current;
    if (
      !outlineId ||
      revision == null ||
      revision !== contentRevision.current ||
      savedContentRevision.current !== revision ||
      pending.current ||
      !row ||
      !canCommit() ||
      historyFlushRevision.current === revision
    ) return;

    historyFlushRevision.current = revision;
    if (row.hidden) return;
    void flushCreditsHistoryFromSavedRow(
      dispatch,
      store.getState,
      db,
      outlineId,
      row,
      () => canCommit() && finalizedContentRevision.current === revision &&
        contentRevision.current === revision,
    );
  }, [db, outlineId, canCommit, dispatch]);

  const finishEditingSession = useCallback(() => {
    const editing = editingSession.current;
    editingSession.current = undefined;
    if (!editing?.dirty ||
        (editing.currentHeading === editing.heading && editing.currentText === editing.text)) return;

    const revision = contentRevision.current;
    finalizedContentRevision.current = revision;
    if (pending.current) {
      pending.current = { ...pending.current, finalizedContentRevision: revision };
      retain(pending.current);
    }
  }, [retain]);

  const save = useCallback(async function saveDraft(overwrite = false) {
    clearTimeout(timer.current);
    const draft = pending.current;
    if (!draft || !db || !outlineId || !canCommit() || saving.current) return;
    saving.current = true;
    let succeeded = false;
    try {
      const { fields, baseline } = draft;
      if ((!Object.hasOwn(fields, "heading") || fields.heading === baseline.heading) &&
          (!Object.hasOwn(fields, "text") || fields.text === baseline.text) &&
          (!Object.hasOwn(fields, "hidden") || !!fields.hidden === !!baseline.hidden)) {
        pending.current = undefined;
        retain(undefined);
        if (mounted.current) {
          setFields({});
          setSaveError(null);
        }
        return;
      }
      if (draft.starter) await persistStarterCreditRows(db, outlineId, draft.starter, canCommit);
      let didWrite = false;
      const result = await putCreditDoc(db, outlineId, { id, ...draft.fields }, {
        baseline: overwrite ? undefined : draft.baseline,
        canCommit,
        onWritten: () => { didWrite = true; },
      });
      if (!result || !canCommit()) throw new Error("Credit save did not complete");
      if (draft.starter) await saveCreditOrder(db, outlineId, [], draft.starter.map(credit => credit.id), true, canCommit);
      if (!canCommit()) return;
      savedRow.current = result;
      savedContentRevision.current = draft.contentRevision ?? contentRevision.current;
      const owner = (store.getState() as RootState).undoable?.present.credits.indexOwner;
      if (mounted.current && owner?.database === db.name && owner.outlineId === outlineId) {
        dispatch(updateCredit({ id, ...draft.fields }));
      }
      if (didWrite) broadcastCreditsUpdate([result]);
      if (pending.current === draft) {
        pending.current = undefined;
        retain(undefined);
        if (mounted.current) setFields({});
      } else if (pending.current) {
        pending.current.baseline = { ...pending.current.baseline, ...draft.fields };
        retain(pending.current);
      }
      if (mounted.current) {
        setFocus(undefined);
        setSaveError(null);
      }
      succeeded = true;
      attemptHistoryFlush();
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof CreditDraftConflict ? "conflict" : "save");
    } finally {
      saving.current = false;
      if (succeeded && pending.current) void saveDraft();
    }
  }, [db, outlineId, canCommit, id, dispatch, retain, attemptHistoryFlush]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      finishEditingSession();
      void save();
    };
  }, [save, finishEditingSession]);

  const edit = (patch: Partial<EditableFields>) => {
    if (readOnly || isDeleting) return;
    const currentDraft = pending.current;
    const currentHeading = currentDraft?.fields.heading ?? currentDraft?.baseline.heading ?? heading;
    const currentText = currentDraft?.fields.text ?? currentDraft?.baseline.text ?? text;
    const headingChanged = Object.hasOwn(patch, "heading") && patch.heading !== currentHeading;
    const textChanged = Object.hasOwn(patch, "text") && patch.text !== currentText;
    const contentChanged = headingChanged || textChanged;
    if (contentChanged) {
      if (!editingSession.current) {
        editingSession.current = {
          heading: currentHeading,
          text: currentText,
          currentHeading,
          currentText,
          dirty: false,
        };
      }
      contentRevision.current += 1;
      finalizedContentRevision.current = undefined;
      editingSession.current = {
        ...editingSession.current,
        currentHeading: patch.heading ?? currentHeading,
        currentText: patch.text ?? currentText,
        dirty: true,
      };
    }
    const state = (store.getState() as RootState).undoable?.present.credits;
    const draft: Draft = {
      baseline: currentDraft?.baseline ?? { id, heading, text, hidden, ...focus },
      fields: { ...currentDraft?.fields, ...patch },
      starter: currentDraft?.starter ?? (state?.isStarterList ? state.list : undefined),
      contentRevision: contentRevision.current,
      finalizedContentRevision: contentChanged ? undefined : currentDraft?.finalizedContentRevision,
    };
    pending.current = draft;
    retain(draft);
    setFields(draft.fields);
    clearTimeout(timer.current);
    if (!saveError) timer.current = setTimeout(() => { void save(); }, AUTOSAVE_DELAY_MS);
  };

  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({
      id,
      disabled: readOnly,
    });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  useGSAP(
    () => {
      if (!creditRef.current) return;

      if (isDeleting) {
        gsap.timeline().fromTo(
          creditRef.current,
          {
            height: creditRef.current.offsetHeight,
            opacity: 1,
          },
          {
            height: 0,
            opacity: 0,
            duration: 0.5,
            ease: "power1.inOut",
          }
        );
      }
    },
    { scope: creditRef, dependencies: [isDeleting] }
  );

  const remove = async () => {
    if (!db || !outlineId || !canCommit() || isDeleting) return;
    setIsDeleting(true);
    clearTimeout(timer.current);
    try {
      const credits = (store.getState() as RootState).undoable?.present.credits;
      const starter = credits?.isStarterList ? credits.list.filter(credit => credit.id !== id) : undefined;
      if (starter) await persistStarterCreditRows(db, outlineId, starter, canCommit);
      const result = await saveCreditOrder(
        db, outlineId, starter ? [id, ...starter.map(credit => credit.id)] : [id],
        starter?.map(credit => credit.id) ?? [], !!starter, canCommit,
      );
      if (!canCommit()) return;
      if (result) broadcastCreditsUpdate([result]);
      pending.current = undefined;
      retain(undefined);
      const owner = (store.getState() as RootState).undoable?.present.credits.indexOwner;
      if (mounted.current && owner?.database === db.name && owner.outlineId === outlineId) dispatch(removeSavedCredit(id));
    } catch (error) {
      console.error("Could not remove credit", error);
      if (mounted.current) setSaveError("remove");
    } finally {
      if (mounted.current) setIsDeleting(false);
    }
  };

  const isHidden = fields.hidden ?? hidden;
  const focusField = () => {
    if (!editingSession.current) {
      const draft = pending.current;
      const currentHeading = draft?.fields.heading ?? draft?.baseline.heading ?? heading;
      const currentText = draft?.fields.text ?? draft?.baseline.text ?? text;
      editingSession.current = {
        heading: currentHeading,
        text: currentText,
        currentHeading,
        currentText,
        dirty: false,
      };
    }
    setFocus({ heading, text });
  };
  const blurField = () => {
    finishEditingSession();
    setFocus(undefined);
    if (!saveError) void save();
    attemptHistoryFlush();
  };

  return (
    <li
      className={cn(
        "flex items-center w-full overflow-clip leading-3 transition-colors",
        isHidden ? "opacity-50" : "",
        selectedCreditId === id ? creditRowSelectedClass : creditRowUnselectedClass
      )}
      ref={(element) => {
        setNodeRef(element);
        creditRef.current = element;
      }}
      style={style}
      id={`credit-editor-${id}`}
      onClick={() => onSelectCredit(id)}
    >
      {!readOnly && (
        <Button
          variant="tertiary"
          className="text-sm ml-auto"
          padding="px-2 py-1"
          svg={Grip}
          {...listeners}
          {...attributes}
          tabIndex={-1}
        />
      )}
      <div className="flex flex-col flex-1 leading-4 text-center px-2 py-1.5 gap-1">
        <Input
          label="Heading"
          className="flex flex-col gap-1"
          hideLabel
          placeholder="Heading"
          value={fields.heading ?? focus?.heading ?? heading}
          onChange={value => edit({ heading: String(value) })}
          onFocus={focusField}
          onBlur={blurField}
          data-ignore-undo="true"
          disabled={readOnly}
          spellCheck
          autoCorrect="off"
        />
        <CreditHistoryTextArea
          value={fields.text ?? focus?.text ?? text}
          onChange={value => edit({ text: String(value) })}
          historyLines={historyLines}
          onRemoveHistoryLine={onRemoveHistoryLine}
          disabled={readOnly}
          onFieldFocus={focusField}
          onFieldBlur={blurField}
        />
        {saveError && !readOnly && (
          <div role="status">
            {saveError === "conflict" ? "This credit changed elsewhere. Your edit is still here."
              : saveError === "remove" ? "Could not remove this credit."
              : "Could not save this credit. Your edit is still here."}
            <Button variant="tertiary" onClick={() => {
              if (saveError === "remove") void remove();
              else void save(saveError === "conflict");
            }}>
              {saveError === "conflict" ? "Save my edit" : "Try again"}
            </Button>
          </div>
        )}
      </div>
      {!readOnly && (
        <>
          <Button
            variant="tertiary"
            className="text-sm"
            padding="px-2 py-1"
            svg={isHidden ? EyeOff : Eye}
            tabIndex={-1}
            onClick={() => edit({ hidden: !isHidden })}
            disabled={isDeleting}
          />
          <Button
            variant="tertiary"
            className="text-sm"
            padding="px-2 py-1"
            svg={Trash2}
            tabIndex={-1}
            onClick={() => { void remove(); }}
            disabled={isDeleting}
          />
        </>
      )}
    </li>
  );
};

const ScopedCredit = (props: CreditProps) => {
  const { db } = useContext(ControllerInfoContext) ?? {};
  const session = db ? getContentDatabaseSessionToken(db.name) : null;
  const identity = useRef({ db, session });
  const sessionGeneration = useRef(0);
  if (identity.current.db !== db || identity.current.session !== session) {
    identity.current = { db, session };
    sessionGeneration.current += 1;
  }
  return <Credit key={JSON.stringify([db?.name, sessionGeneration.current, props.outlineId, props.id])} db={db} {...props} />;
};

export default memo(ScopedCredit);
