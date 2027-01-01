import Button from "../../components/Button/Button";
import { Plus, Check, FolderOpen } from "lucide-react";
import { useDispatch, useSelector } from "../../hooks";
import { selectCredit, updateList } from "../../store/creditsSlice";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Credit, { dismissCreditDraft, getUnlistedCreditDrafts } from "./Credit";
import { DndContext, useDroppable, DragEndEvent } from "@dnd-kit/core";
import cn from "classnames";
import { useSensors } from "../../utils/dndUtils";

import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  addSavedCreditAtOrder,
  retryCreditOrderSave,
  retryUndoRedoSave,
  applyRemoveLineFromCreditsHistoryMap,
  flattenCreditsHistoryLines,
  removeCreditsHistoryLineEverywhere,
} from "../../store/creditsSlice";
import store, { broadcastCreditsUpdate } from "../../store/store";
import { ControllerInfoContext, globalDb } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { putCreditHistoryDoc } from "../../utils/dbUtils";
import { keepElementInView } from "../../utils/generalUtils";
import { RootState } from "../../store/store";
import generateRandomId from "../../utils/generateRandomId";
import CreditsEditorSkeleton from "./CreditsEditorSkeleton";
import ExistingCreditsDrawer from "./ExistingCreditsDrawer";
import { isViewOnlyAccess } from "../../utils/accessTiers";
import { getContentDatabaseSessionToken } from "../../utils/contentReplicationActivity";
import {
  getCreditAddRequest,
  getOrCreateCreditAddRequest,
  persistCreditAddRequest,
  subscribeToCreditAddRequest,
} from "../../utils/creditAdd";

const CreditsEditor = ({
  className,
  isMobile: isMobileOverride,
}: {
  className?: string;
  isMobile?: boolean;
}) => {
  const { list, initialList, isLoading, selectedCreditId, creditsHistory, orderSaveFailed, undoRedoSaveStatus } =
    useSelector((state: RootState) => state.undoable.present.credits);
  /** Pouch / UI: edit whichever outline is selected in Outlines; fall back to active. */
  const outlineId = useSelector(
    (state: RootState) =>
      state.undoable.present.itemLists.selectedList?._id ??
      state.undoable.present.itemLists.activeList?._id,
  );
  const dispatch = useDispatch();
  const { db, isMobile: contextIsMobile } = useContext(ControllerInfoContext) ?? {};
  const isMobile = isMobileOverride ?? contextIsMobile ?? false;
  const { access } = useContext(GlobalInfoContext) ?? {};
  const readOnly = isViewOnlyAccess(access);

  const [addStatus, setAddStatus] = useState<"saving" | "added" | "failed">();
  const addMounted = useRef(false);
  const addView = useRef<{ database?: PouchDB.Database; session: symbol | null; outline?: string }>({ session: null });
  const session = db ? getContentDatabaseSessionToken(db.name) : null;
  addView.current = { database: db, session, outline: outlineId };
  const [isAddExistingOpen, setIsAddExistingOpen] = useState(false);
  const [, refreshDrafts] = useState(0);
  const unlistedDrafts = readOnly || isLoading ? [] : getUnlistedCreditDrafts(db, outlineId, list);

  useEffect(() => {
    addMounted.current = true;
    return () => {
      addMounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!db || !outlineId) {
      setAddStatus(undefined);
      return;
    }
    const request = getCreditAddRequest(db, session, outlineId);
    setAddStatus(request?.status);
    return request ? subscribeToCreditAddRequest(request, setAddStatus) : undefined;
  }, [db, outlineId, session]);

  const addNewCredit = async () => {
    if (!db || !outlineId || readOnly) return;
    const canCommit = () => globalDb === db && getContentDatabaseSessionToken(db.name) === session;
    const selectedCredits = () => (store.getState() as RootState).undoable.present.credits;
    const credits = selectedCredits();
    if (!canCommit() || credits.indexOwner?.database !== db.name || credits.indexOwner.outlineId !== outlineId) return;
    const request = getOrCreateCreditAddRequest(
      db,
      session,
      outlineId,
      credits.list.map(credit => credit.id),
      credits.selectedCreditId,
      generateRandomId,
      credits.isStarterList ? credits.list : undefined,
    );
    if (request.inFlight) return;
    setAddStatus("saving");
    try {
      const latestOrder = () => {
        const currentCredits = selectedCredits();
        return currentCredits.indexOwner?.database === db.name && currentCredits.indexOwner.outlineId === outlineId
          ? currentCredits.list.map(credit => credit.id)
          : undefined;
      };
      const result = await persistCreditAddRequest(request, canCommit, latestOrder);
      if (!result || !canCommit()) return;
      broadcastCreditsUpdate(result.index ? [result.doc, result.index] : [result.doc]);
      const owner = selectedCredits().indexOwner;
      const currentView = addView.current;
      if (currentView.database === db && currentView.session === session && currentView.outline === outlineId &&
          owner?.database === db.name && owner.outlineId === outlineId) {
        dispatch(addSavedCreditAtOrder({
          credit: {
            id: result.doc.id,
            heading: result.doc.heading ?? "",
            text: result.doc.text ?? "",
            hidden: result.doc.hidden,
            generatedBaselineText: result.doc.generatedBaselineText,
            generatedSource: result.doc.generatedSource,
            generatedTextOverridden: result.doc.generatedTextOverridden,
          },
          creditIds: result.index?.creditIds,
          select: selectedCredits().selectedCreditId === request.anchorId,
        }));
      }
      if (currentView.database === db && currentView.session === session && currentView.outline === outlineId) {
        if (addMounted.current) {
          setAddStatus("added");
          setTimeout(() => {
            if (addMounted.current) setAddStatus(previous => previous === "added" ? undefined : previous);
          }, 500);
        }
      }
    } catch (error) {
      const currentView = addView.current;
      if (addMounted.current && canCommit() && currentView.database === db && currentView.session === session &&
          currentView.outline === outlineId) {
        setAddStatus("failed");
      }
      console.error("Could not add credit", error);
    }
  };

  const { setNodeRef } = useDroppable({
    id: "credits-list",
  });

  const sensors = useSensors();

  const allHistoryLines = useMemo(
    () => flattenCreditsHistoryLines(creditsHistory),
    [creditsHistory],
  );

  const handleSelectCredit = useCallback((creditId: string) => {
    dispatch(selectCredit(creditId));
  }, [dispatch]);

  const removeGlobalHistoryLine = useCallback(
    (line: string) => {
      const before = creditsHistory;
      const after = applyRemoveLineFromCreditsHistoryMap(before, line);
      if (after === before) return;
      dispatch(removeCreditsHistoryLineEverywhere(line));
      if (!db) return;
      const session = getContentDatabaseSessionToken(db.name);
      for (const heading of Object.keys(before)) {
        const lines = after[heading] ?? [];
        if (JSON.stringify(before[heading]) !== JSON.stringify(lines)) {
          void putCreditHistoryDoc(db, heading, lines, before[heading], () =>
            globalDb === db && getContentDatabaseSessionToken(db.name) === session).catch(console.error);
        }
      }
    },
    [creditsHistory, db, dispatch],
  );

  /** Scroll selected row into view; keyed off selection only so blur-driven list edits do not scroll to the wrong row. */
  const scrollSelectedCreditIntoView = useCallback(() => {
    if (!selectedCreditId) return;
    const creditElement = document.getElementById(
      `credit-editor-${selectedCreditId}`,
    );
    const creditsList = document.getElementById("credits-list");
    if (creditElement && creditsList) {
      keepElementInView({
        child: creditElement,
        parent: creditsList,
      });
    }
  }, [selectedCreditId]);

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      if (readOnly) return;
      const { over, active } = event;
      if (!over || !active) return;

      const { id: overId } = over;
      const { id: activeId } = active;
      const updatedCredits = [...list];
      const newIndex = updatedCredits.findIndex(
        (credit) => credit.id === overId,
      );
      const oldIndex = updatedCredits.findIndex(
        (credit) => credit.id === activeId,
      );
      if (oldIndex === newIndex) return;

      const element = list[oldIndex];
      updatedCredits.splice(oldIndex, 1);
      updatedCredits.splice(newIndex, 0, element);
      dispatch(updateList(updatedCredits));

      requestAnimationFrame(() => {
        scrollSelectedCreditIntoView();
      });
    },
    [readOnly, list, dispatch, scrollSelectedCreditIntoView],
  );

  useEffect(() => {
    scrollSelectedCreditIntoView();
  }, [scrollSelectedCreditIntoView]);

  return (
    <DndContext onDragEnd={onDragEnd} sensors={sensors}>
      <div
        data-testid="credits-editor-container"
        className={cn(
          "flex flex-col p-2 gap-2 max-md:w-full md:w-1/2 flex-1 min-h-0",
          className
        )}
      >
        <h2 className="text-xl font-semibold text-center h-fit">Credits</h2>
        {!isLoading && list.length === 0 && (
          <p className="text-sm px-2">
            {readOnly
              ? "This credits list is empty."
              : "This credits list is empty. Click the button below to add some credits."}
          </p>
        )}
        {isLoading && <CreditsEditorSkeleton readOnly={readOnly} />}
        {!isLoading && (
          <>
            <ul
              className="scrollbar-variable flex flex-col gap-2 w-full overflow-y-auto overflow-x-hidden flex-1 min-h-0 pr-2"
              id="credits-list"
              ref={setNodeRef}
            >
              <SortableContext
                items={list.map((credit) => credit.id)}
                strategy={verticalListSortingStrategy}
              >
                {list.map((credit) => {
                  return (
                    <Credit
                      onSelectCredit={handleSelectCredit}
                      selectedCreditId={selectedCreditId}
                      key={credit.id}
                      outlineId={outlineId}
                      initialList={initialList}
                      heading={credit.heading}
                      text={credit.text}
                      hidden={credit.hidden}
                      id={credit.id}
                      historyLines={allHistoryLines}
                      onRemoveHistoryLine={
                        readOnly ? undefined : removeGlobalHistoryLine
                      }
                      readOnly={readOnly}
                    />
                  );
                })}
              </SortableContext>
            </ul>
            {!readOnly && (
              <section className="flex min-h-0 flex-col gap-2">
                <div className="mt-2 flex gap-2">
                  <Button
                    className="flex-1 justify-center text-sm"
                    svg={addStatus === "added" ? Check : Plus}
                    color={addStatus === "added" ? "#84cc16" : "#22d3ee"}
                    disabled={addStatus === "saving" || !db || !outlineId}
                    onClick={() => { void addNewCredit(); }}
                  >
                    {addStatus === "saving" ? "Adding..." : addStatus === "failed" ? "Retry Add Credit" : "Add Credit"}
                  </Button>
                  <Button
                    className="flex-1 justify-center text-sm"
                    svg={FolderOpen}
                    color="#a78bfa"
                    disabled={!db || !outlineId}
                    onClick={() => setIsAddExistingOpen(true)}
                  >
                    Existing credits
                  </Button>
                </div>
                {addStatus === "failed" && <p role="status">Could not add the credit.</p>}
                {orderSaveFailed && (
                  <div role="status">
                    Could not save the credits order.
                    <Button variant="tertiary" onClick={() => dispatch(retryCreditOrderSave())}>Try again</Button>
                  </div>
                )}
                {undoRedoSaveStatus && (
                  <div role="status">
                    {undoRedoSaveStatus.state === "saving"
                      ? `Saving ${undoRedoSaveStatus.savingCount} undo or redo change${undoRedoSaveStatus.savingCount === 1 ? "" : "s"}...`
                      : undoRedoSaveStatus.state === "conflict"
                        ? `${undoRedoSaveStatus.conflictCount} undo or redo change${undoRedoSaveStatus.conflictCount === 1 ? "" : "s"} conflict with saved values. Apply them to the latest saved values?`
                        : undoRedoSaveStatus.state === "mixed"
                          ? `${undoRedoSaveStatus.savingCount} saving; ${undoRedoSaveStatus.failedCount} need retry; ${undoRedoSaveStatus.conflictCount} conflict${undoRedoSaveStatus.conflictCount === 1 ? "" : "s"}.`
                          : `Undo or redo is visible here, but ${undoRedoSaveStatus.failedCount} change${undoRedoSaveStatus.failedCount === 1 ? "" : "s"} has not been saved.`}
                    {undoRedoSaveStatus.savingCount === 0 && (
                      <Button variant="tertiary" onClick={() => dispatch(retryUndoRedoSave())}>
                        {undoRedoSaveStatus.conflictCount > 0 ? "Retry / apply" : "Try again"}
                      </Button>
                    )}
                  </div>
                )}
                <ExistingCreditsDrawer
                  isOpen={isAddExistingOpen}
                  onClose={() => setIsAddExistingOpen(false)}
                  db={db}
                  outlineId={outlineId}
                  currentListIds={list.map((c) => c.id)}
                  isMobile={isMobile ?? false}
                />
              </section>
            )}
          </>
        )}
        {unlistedDrafts.map(credit => (
          <div key={credit.id} role="status" className="px-2 text-sm whitespace-pre-wrap">
            <p>This credit was removed from the list. You can copy your draft below.</p>
            <p>{credit.heading}</p>
            <p>{credit.text}</p>
            <Button variant="tertiary" onClick={() => {
              dismissCreditDraft(db, outlineId, credit.id);
              refreshDrafts(value => value + 1);
            }}>Dismiss draft</Button>
          </div>
        ))}
      </div>
    </DndContext>
  );
};

export default CreditsEditor;
