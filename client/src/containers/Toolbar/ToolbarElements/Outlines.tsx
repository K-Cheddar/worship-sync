import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Plus, Check, List } from "lucide-react";
import { useDispatch, useSelector } from "../../../hooks";
import {
  initiateItemLists,
  removeFromItemLists,
  selectItemList,
  setInitialItemList,
  updateItemLists,
  updateItemListsFromRemote,
  setActiveItemList,
  retryRegistrySave,
  keepRegistryChanges,
} from "../../../store/itemListsSlice";
import PopoverPanel from "../../../components/PopOver/PopoverPanel";
import Button from "../../../components/Button/Button";
import Outline from "./Outline";
import { DBItemListDetails, ItemList } from "../../../types";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import {
  createItemListFromExisting,
  createNewItemList,
} from "../../../utils/itemUtil";
import { DndContext, DragEndEvent, useDroppable } from "@dnd-kit/core";
import { useSensors } from "../../../utils/dndUtils";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useGlobalBroadcast } from "../../../hooks/useGlobalBroadcast";
import { ActionCreators } from "redux-undo";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { cn } from "../../../utils/cnHelper";
import { toolbarTabClassName } from "./ToolbarButton";
import OutlinesPickerSkeleton from "./OutlinesPickerSkeleton";
import { loadItemListsDoc } from "../../../utils/controllerBootstrapDocs";
import { subscribeToContentDocumentChanges } from "../../../store/itemCacheSync";
import { useToast } from "../../../context/toastContext";
import {
  DEFAULT_OUTLINE_SCOPE,
  filterOutlinesByScope,
} from "../../../utils/outlineScope";
import { useActiveControllerProfile } from "../../../context/activeController";
import { publishPreparedMediaContext } from "../../../utils/preparedMediaContext";
import { usePresentationControllerMode } from "../../../context/presentationControllerMode";

/** Shared popover chrome (matches service outlines left column). */
const OUTLINE_POPOVER_CONTENT =
  "min-w-[18rem] max-w-[min(26rem,calc(100vw-1.5rem))] overflow-x-visible border-gray-600 bg-gray-800 text-white shadow-md";
const OUTLINE_POPOVER_HEADER = "px-5 pt-2 pb-1.5";
const OUTLINE_POPOVER_BODY = "px-5 pb-3 pt-1.5";
type OutlinesProps = {
  className?: string;
  /** Full-width header-style trigger for the service outline column (vs compact toolbar). */
  servicePanel?: boolean;
  /** Use the same tab styling as the main toolbar row (overlay controller). */
  matchToolbarTabs?: boolean;
};

const Services = ({
  className,
  servicePanel = false,
  matchToolbarTabs = false,
}: OutlinesProps) => {
  const {
    currentLists,
    activeList,
    selectedList,
    scope,
    isInitialized: itemListsReady,
    registrySave = { status: "idle" },
  } = useSelector((state) => state.undoable.present.itemLists);
  const itemListsReadyRef = useRef(itemListsReady);
  itemListsReadyRef.current = itemListsReady;

  const scopedLists = useMemo(
    () => filterOutlinesByScope(currentLists, scope),
    [currentLists, scope],
  );
  const canSetActive = scope === DEFAULT_OUTLINE_SCOPE;
  const { mode } = usePresentationControllerMode();
  const isEditMode = mode === "edit";
  const heading = `Current Outlines (${scopedLists.length})`;

  const dispatch = useDispatch();
  const [outlinePopoverOpen, setOutlinePopoverOpen] = useState(false);
  const activeControllerProfile = useActiveControllerProfile();
  const selectOutline = useCallback(
    (outlineId: string) => {
      dispatch(selectItemList(outlineId));
      setOutlinePopoverOpen(false);
      const outline = currentLists.find((list) => list._id === outlineId);
      publishPreparedMediaContext({
        controllerProfileId: activeControllerProfile.id,
        controllerProfileName: activeControllerProfile.name,
        outlineScope: activeControllerProfile.outlineScope,
        outlineId,
        outlineName: outline?.name,
        contextSource: "local runtime selection",
      });
    },
    [activeControllerProfile, currentLists, dispatch],
  );

  const { db, updater, bootstrapReady } = useContext(ControllerInfoContext) || {};
  const currentDatabaseRef = useRef(db);
  currentDatabaseRef.current = db;
  const { access } = useContext(GlobalInfoContext) || {};
  const { showToast } = useToast();
  const [justAdded, setJustAdded] = useState(false);
  const [isCreatingOutline, setIsCreatingOutline] = useState(false);
  const creationOwnerRef = useRef<{ db: typeof db; scope: string } | null>(null);
  useEffect(() => {
    const owner = { db, scope };
    creationOwnerRef.current = owner;
    setIsCreatingOutline(false);
    setJustAdded(false);
    return () => { creationOwnerRef.current = null; };
  }, [db, scope]);
  const currentListsRef = useRef(currentLists);
  currentListsRef.current = currentLists;
  useEffect(() => {
    if (registrySave.status !== "error") return;
    showToast(
      registrySave.hasCurrentConflicts
        ? "Another saved edit overlaps your outline changes. Your changes remain open here; review the save options in the outline picker."
        : "Could not save outline changes. Your edits are still here; retry the save before closing or reloading this app.",
      "error",
    );
  }, [registrySave.hasCurrentConflicts, registrySave.status, showToast]);
  const registryRefreshRef = useRef<(() => void) | null>(null);

  const { setNodeRef } = useDroppable({
    id: "items-lists",
  });

  const sensors = useSensors();

  const onDragEnd = (event: DragEndEvent) => {
    const { over, active } = event;
    if (!over || !active) return;

    const { id } = over;
    const { id: activeId } = active;
    const updatedItemLists = [...currentLists];
    const newIndex = updatedItemLists.findIndex((list) => list._id === id);
    const oldIndex = updatedItemLists.findIndex(
      (list) => list._id === activeId,
    );
    if (newIndex < 0 || oldIndex < 0) return;
    const element = currentLists[oldIndex];
    updatedItemLists.splice(oldIndex, 1);
    updatedItemLists.splice(newIndex, 0, element);
    dispatch(updateItemLists(updatedItemLists));
  };

  useEffect(() => {
    let cancelled = false;
    if (!db) return () => { cancelled = true; };
    const dbAtStart = db;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let dirty = false;
    let hasApplied = false;
    let lastRevision: string | undefined;

    const refreshRegistry = async () => {
      if (cancelled || currentDatabaseRef.current !== dbAtStart) return;
      if (reading) {
        dirty = true;
        return;
      }
      reading = true;
      dirty = false;
      const requestGeneration = ++generation;
      try {
        const response = await loadItemListsDoc(dbAtStart);
        if (cancelled || currentDatabaseRef.current !== dbAtStart || requestGeneration !== generation) return;
        if (!response && !bootstrapReady && !hasApplied) return;
        if (hasApplied && response?._rev === lastRevision) return;
        hasApplied = true;
        lastRevision = response?._rev;
        const _itemLists = response?.itemLists ?? [];
        const _activeList = response?.activeList;
        if (!itemListsReadyRef.current) {
          dispatch(
            initiateItemLists({
              itemLists: _itemLists,
            }),
          );
          if (_activeList?._id) {
            dispatch(setInitialItemList(_activeList._id));
          }
        } else {
          dispatch(
            updateItemListsFromRemote({
              itemLists: _itemLists,
              activeListId: _activeList?._id,
            }),
          );
        }
      } catch (e) {
        if (cancelled || currentDatabaseRef.current !== dbAtStart || requestGeneration !== generation) return;
        console.error(e);
        if (!itemListsReadyRef.current) {
          showToast(
            "Could not load service outlines. Reload the page before editing outlines.",
            "error",
          );
        } else {
          showToast(
            "Could not refresh the outline list. Your current list is still open.",
            "error",
          );
        }
      } finally {
        reading = false;
        if (dirty && !cancelled) scheduleRegistryRefresh();
      }
    };

    function scheduleRegistryRefresh() {
      if (cancelled) return;
      generation += 1;
      dirty = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        dirty = false;
        void refreshRegistry();
      }, 0);
    }

    registryRefreshRef.current = scheduleRegistryRefresh;
    const unsubscribe = subscribeToContentDocumentChanges(dbAtStart, (changes) => {
      if (changes.some(({ id }) => id === "ItemLists")) scheduleRegistryRefresh();
    });
    void refreshRegistry();
    return () => {
      cancelled = true;
      generation += 1;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
      if (registryRefreshRef.current === scheduleRegistryRefresh) registryRefreshRef.current = null;
    };
  }, [db, bootstrapReady, dispatch, showToast]);

  const updateItemListsFromExternal = useCallback((event: CustomEventInit) => {
    const updates = event.detail;
    if (!db || !Array.isArray(updates) ||
      !updates.some((update) => update?._id === "ItemLists")) return;
    registryRefreshRef.current?.();
  }, [db]);

  useEffect(() => {
    if (!updater) return;
    updater.addEventListener("update", updateItemListsFromExternal);

    return () =>
      updater.removeEventListener("update", updateItemListsFromExternal);
  }, [updater, updateItemListsFromExternal]);

  useGlobalBroadcast(updateItemListsFromExternal);

  const _updateItemLists = (list: ItemList) => {
    dispatch(
      updateItemLists(
        currentLists.map((item) => (item._id === list._id ? list : item)),
      ),
    );
    if (list._id === selectedList?._id) {
      selectOutline(list._id);
    }
  };

  const addOutline = async () => {
    const owner = creationOwnerRef.current;
    if (!owner || isCreatingOutline) return;
    setIsCreatingOutline(true);
    try {
      const newList = await createNewItemList({
        db,
        name: "New Outline",
        currentLists,
        controllerScope: scope,
      });
      if (creationOwnerRef.current !== owner) return;
      setJustAdded(true);
      dispatch(updateItemLists([...currentListsRef.current, newList]));
      selectOutline(newList._id);
      setTimeout(() => {
        if (creationOwnerRef.current === owner) setJustAdded(false);
      }, 2000);
    } catch (error) {
      if (creationOwnerRef.current !== owner) return;
      console.error(error);
      showToast("Could not create service outline. Try again.", "error");
    } finally {
      if (creationOwnerRef.current === owner) setIsCreatingOutline(false);
    }
  };

  const triggerIconSize = "md";
  const triggerVariant = servicePanel
    ? "tertiary"
    : matchToolbarTabs
      ? outlinePopoverOpen
        ? "none"
        : "tertiary"
      : "primary";
  const triggerClass = cn(
    servicePanel
      ? "w-full max-w-none justify-center gap-2 border-0 px-3 py-2.5 text-xs font-bold text-white shadow-none hover:bg-white/10 active:bg-white/[0.12]"
      : matchToolbarTabs
        ? cn(toolbarTabClassName(outlinePopoverOpen, false), "max-w-64")
        : "max-w-64",
  );
  const triggerColor =
    matchToolbarTabs && !servicePanel && outlinePopoverOpen
      ? "#ffffff"
      : undefined;

  if (!itemListsReady) {
    return (
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          servicePanel && "w-full",
          className,
        )}
      >
        <OutlinesPickerSkeleton
          servicePanel={servicePanel}
          matchToolbarTabs={matchToolbarTabs}
          className={servicePanel ? "w-full min-w-0" : undefined}
        />
      </div>
    );
  }

  return (
    <DndContext
      onDragEnd={access === "full" && isEditMode ? onDragEnd : undefined}
      sensors={sensors}
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          servicePanel && "w-full",
          className,
        )}
      >
        <PopoverPanel
          open={outlinePopoverOpen}
          onOpenChange={setOutlinePopoverOpen}
          TriggeringButton={
            <Button
              data-testid="controller-outline-picker"
              data-outline-id={selectedList?._id}
              svg={List}
              iconSize={triggerIconSize}
              variant={triggerVariant}
              color={triggerColor}
              className={triggerClass}
              truncate
            >
              {selectedList?.name}{registrySave.status === "error" ? " · Save failed" : ""}
            </Button>
          }
          align="start"
          contentClassName={OUTLINE_POPOVER_CONTENT}
          headerRowClassName={OUTLINE_POPOVER_HEADER}
          bodyClassName={OUTLINE_POPOVER_BODY}
        >
          <div className="flex min-w-0 flex-col gap-1.5">
            {registrySave.status === "saving" && (
              <p className="border-b border-gray-600 pb-2 text-sm" role="status">
                Saving outline changes…
              </p>
            )}
            {registrySave.status === "error" && (
              <section className="space-y-2 border-b border-amber-400/40 pb-3 text-sm" aria-label="Outline save error">
                <p role="alert">Your unsaved outline changes remain available in this app session.</p>
                {registrySave.hasCurrentConflicts && (
                  <p className="text-xs text-amber-100">
                    Keeping your changes can replace overlapping saved values, including the church-wide live outline. Historical revisions remain untouched.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button disabled={access !== "full"} variant="secondary" onClick={() => dispatch(retryRegistrySave())}>
                    Retry save
                  </Button>
                  {registrySave.hasCurrentConflicts && (
                    <Button disabled={access !== "full"} variant="secondary" onClick={() => dispatch(keepRegistryChanges())}>
                      Keep my changes
                    </Button>
                  )}
                </div>
              </section>
            )}
            <div className="flex min-w-0 flex-1 gap-4">
              <section className="flex h-full min-w-0 flex-1 flex-col p-0">
                <h3 className="mb-1.5 border-b border-gray-600 pb-2 text-center text-sm font-bold text-gray-100">
                  {heading}
                </h3>
                <ul
                  data-testid="controller-outline-list"
                  ref={setNodeRef}
                  className="scrollbar-variable max-h-[min(18rem,50vh)] min-w-0 flex-1 overflow-x-visible overflow-y-auto"
                >
                  <SortableContext
                    items={scopedLists.map((list) => list._id)}
                    strategy={verticalListSortingStrategy}
                  >
                    {scopedLists.map((list, index) => (
                      <Outline
                        key={list._id}
                        list={list}
                        panel
                        canEdit={access === "full" && isEditMode}
                        disableDrag={access !== "full" || !isEditMode}
                        isSelected={list._id === selectedList?._id}
                        selectList={(listId: string) => selectOutline(listId)}
                        showSetActive={canSetActive}
                        setActiveList={
                          canSetActive
                            ? (listId: string) =>
                              dispatch(setActiveItemList(listId))
                            : undefined
                        }
                        isActive={list._id === activeList?._id}
                        copyList={async (listToCopy) => {
                          const newList = await createItemListFromExisting({
                            db,
                            currentLists,
                            list: listToCopy,
                            controllerScope: scope,
                          });
                          if (newList) {
                            dispatch(
                              updateItemLists([...currentLists, newList]),
                            );
                            selectOutline(newList._id);
                          }
                        }}
                        deleteList={
                          index === 0
                            ? undefined
                            : async (id) => {
                              dispatch(removeFromItemLists(id));
                              if (db) {
                                const existingList: DBItemListDetails =
                                  await db.get(id);
                                db.remove(existingList);
                                if (selectedList?._id === id) {
                                  const next = scopedLists.find(
                                    (l) => l._id !== id,
                                  );
                                  if (next) {
                                    selectOutline(next._id);
                                  }
                                }
                                if (canSetActive && activeList?._id === id) {
                                  const presentationFallback =
                                    filterOutlinesByScope(
                                      currentLists.filter((l) => l._id !== id),
                                      DEFAULT_OUTLINE_SCOPE,
                                    )[0];
                                  if (presentationFallback) {
                                    dispatch(
                                      setActiveItemList(
                                        presentationFallback._id,
                                      ),
                                    );
                                  }
                                }
                              }
                              dispatch(ActionCreators.clearHistory());
                            }
                        }
                        updateList={(listToUpdate) => {
                          _updateItemLists(listToUpdate);
                        }}
                      />
                    ))}
                  </SortableContext>
                </ul>
              </section>
            </div>
            {access === "full" && isEditMode && (
              <Button
                svg={justAdded ? Check : Plus}
                color={justAdded ? "#84cc16" : "#22d3ee"}
                className="w-full justify-center py-2 text-xs font-semibold"
                variant="primary"
                disabled={justAdded || isCreatingOutline}
                isLoading={isCreatingOutline}
                onClick={() => {
                  void addOutline();
                }}
              >
                {justAdded ? "Added." : "Add New Service"}
              </Button>
            )}
          </div>
        </PopoverPanel>
      </div>
    </DndContext>
  );
};

export default Services;
