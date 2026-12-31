import { itemDocumentToLibraryEntry } from "./itemLibrary";
import type PouchDB from "pouchdb-browser";
import type { ParsedBibleRef } from "../integrations/servicePlanning/parseBibleReference";
import type { BibleFontMode, MediaType, ServiceItem } from "../types";
import type { OutlineItemCandidate } from "../types/servicePlanningImport";
import generateRandomId from "./generateRandomId";
import { createNewHeading } from "./itemUtil";
import {
  createBibleItemFromParsedReference,
  getBibleImportDisplayName,
} from "./servicePlanningBibleImport";
import { DEFAULT_BIBLE_VERSION, resolveBibleVersion } from "./bibleVersions";

type InsertServicePlanningOutlineCandidatesArgs = {
  outlineCandidates: OutlineItemCandidate[];
  currentList: ServiceItem[];
  libraryItems: ServiceItem[];
  db: PouchDB.Database | undefined;
  bibleDb?: Pick<PouchDB.Database, "get" | "put"> | undefined;
  defaultBibleBackground: string;
  defaultBibleMediaInfo?: MediaType;
  defaultBibleBackgroundBrightness: number;
  defaultBibleFontMode: BibleFontMode;
  defaultBibleVersion?: string;
};

type InsertServicePlanningOutlineCandidatesResult = {
  newList: ServiceItem[];
  inserted: number;
  createdItems: ServiceItem[];
  listChanged: boolean;
};

export type ExecuteServicePlanningOutlineStepResult = {
  newList: ServiceItem[];
  inserted: number;
  createdItems: ServiceItem[];
  listChanged: boolean;
  activeListId?: string;
};

export type ServicePlanningOutlineSyncStep =
  | {
      kind: "ensureHeading";
      headingName: string;
    }
  | {
      kind: "insertSong";
      headingName: string;
      candidate: OutlineItemCandidate;
    }
  | {
      kind: "insertBible";
      headingName: string;
      candidate: OutlineItemCandidate;
    }
  | {
      kind: "insertSongAtEnd";
      candidate: OutlineItemCandidate;
    }
  | {
      kind: "insertBibleAtEnd";
      candidate: OutlineItemCandidate;
    }
  | {
      kind: "insertCustomDocument";
      headingName: string;
      candidate: OutlineItemCandidate;
    }
  | {
      kind: "insertCustomDocumentAtEnd";
      candidate: OutlineItemCandidate;
    };

type ExecuteServicePlanningOutlineStepArgs = Omit<
  InsertServicePlanningOutlineCandidatesArgs,
  "outlineCandidates"
> & {
  step: ServicePlanningOutlineSyncStep;
};

type HeadingGroup = {
  headingName: string;
  candidates: OutlineItemCandidate[];
};

type GroupedOutlineCandidates = {
  headingGroups: HeadingGroup[];
  tailCandidates: OutlineItemCandidate[];
};

const isInsertableSongCandidate = (candidate: OutlineItemCandidate) =>
  candidate.outlineItemType === "song" &&
  Boolean(candidate.matchedLibraryItem);

const isInsertableBibleCandidate = (candidate: OutlineItemCandidate) =>
  candidate.outlineItemType === "bible" && Boolean(candidate.parsedRef);

const getCustomDocumentId = (candidate: OutlineItemCandidate): string =>
  candidate.customDocumentId?.trim() ||
  (candidate.matchedLibraryItem?.type === "free"
    ? candidate.matchedLibraryItem._id.trim()
    : "");

const isInsertableCustomDocumentCandidate = (candidate: OutlineItemCandidate) =>
  candidate.outlineItemType === "custom-document" &&
  candidate.matchedLibraryItem?.type === "free" &&
  getCustomDocumentId(candidate) === candidate.matchedLibraryItem._id;

const buildHeadingGroups = (
  outlineCandidates: OutlineItemCandidate[],
): GroupedOutlineCandidates => {
  const groups: HeadingGroup[] = [];
  const seenHeadings = new Set<string>();
  const tailCandidates: OutlineItemCandidate[] = [];

  for (const candidate of outlineCandidates) {
    if (
      !isInsertableSongCandidate(candidate) &&
      !isInsertableBibleCandidate(candidate) &&
      !isInsertableCustomDocumentCandidate(candidate)
    ) {
      continue;
    }
    if (!candidate.headingName) {
      tailCandidates.push(candidate);
      continue;
    }

    const headingName = candidate.headingName;
    if (!seenHeadings.has(headingName)) {
      seenHeadings.add(headingName);
      groups.push({ headingName, candidates: [] });
    }
    groups
      .find((group) => group.headingName === headingName)!
      .candidates.push(candidate);
  }

  return { headingGroups: groups, tailCandidates };
};

const normalizeOutlineItemName = (name: string): string =>
  name.toLowerCase().replace(/\s+/g, " ").trim();

const findHeadingIndex = (list: ServiceItem[], headingName: string): number =>
  list.findIndex(
    (item) =>
      item.type === "heading" &&
      normalizeOutlineItemName(item.name) ===
        normalizeOutlineItemName(headingName),
  );

const getSectionEndIndex = (
  list: ServiceItem[],
  headingIndex: number,
): number => {
  for (let i = headingIndex + 1; i < list.length; i++) {
    if (list[i].type === "heading") return i;
  }
  return list.length;
};

const getOutlineCandidateItemName = (
  candidate: OutlineItemCandidate,
): string | null => {
  if (candidate.outlineItemType === "song") {
    return candidate.matchedLibraryItem?.name ?? null;
  }
  if (candidate.outlineItemType === "bible" && candidate.parsedRef) {
    return (
      candidate.title?.trim() ||
      getBibleImportDisplayName(
        candidate.parsedRef,
        candidate.parsedRef.version,
      )
    );
  }
  if (isInsertableCustomDocumentCandidate(candidate)) {
    return candidate.matchedLibraryItem?.name?.trim() || null;
  }
  return null;
};

export const isOutlineCandidatePresentInList = (
  list: ServiceItem[],
  headingName: string,
  candidate: OutlineItemCandidate,
): boolean => {
  const headingIndex = findHeadingIndex(list, headingName);
  if (headingIndex === -1) return false;

  const candidateName = getOutlineCandidateItemName(candidate);
  if (!candidateName) return false;

  if (isInsertableCustomDocumentCandidate(candidate)) {
    return list
      .slice(headingIndex + 1, getSectionEndIndex(list, headingIndex))
      .some(
        (item) =>
          item.type === "free" &&
          item._id === getCustomDocumentId(candidate),
      );
  }

  const candidateNameLower = normalizeOutlineItemName(candidateName);
  const sectionEndIndex = getSectionEndIndex(list, headingIndex);

  return list
    .slice(headingIndex + 1, sectionEndIndex)
    .some((item) => normalizeOutlineItemName(item.name) === candidateNameLower);
};

export const planServicePlanningOutlineSyncSteps = (
  outlineCandidates: OutlineItemCandidate[],
  currentList: ServiceItem[] = [],
): ServicePlanningOutlineSyncStep[] => {
  const { headingGroups, tailCandidates } = buildHeadingGroups(outlineCandidates);
  const steps: ServicePlanningOutlineSyncStep[] = [];
  let plannedList = [...currentList];

  for (const group of headingGroups) {
    const headingExists = findHeadingIndex(plannedList, group.headingName) !== -1;
    const itemSteps: ServicePlanningOutlineSyncStep[] = [];
    let groupList = plannedList;

    if (!headingExists) {
      groupList = [
        ...plannedList,
        {
          _id: `planned-heading-${group.headingName}`,
          name: group.headingName,
          type: "heading",
          listId: `planned-heading-${group.headingName}`,
        },
      ];
    }

    for (const candidate of group.candidates) {
      if (isOutlineCandidatePresentInList(groupList, group.headingName, candidate)) {
        continue;
      }
      const candidateName = getOutlineCandidateItemName(candidate);
      if (!candidateName) continue;
      const customDocumentId = isInsertableCustomDocumentCandidate(candidate)
        ? getCustomDocumentId(candidate)
        : "";

      itemSteps.push({
        kind: candidate.outlineItemType === "bible"
          ? "insertBible"
          : candidate.outlineItemType === "custom-document"
            ? "insertCustomDocument"
            : "insertSong",
        headingName: group.headingName,
        candidate,
      });
      groupList = [
        ...groupList,
        {
          _id: customDocumentId || `planned-item-${group.headingName}-${candidateName}`,
          name: candidateName,
          type: candidate.outlineItemType === "custom-document"
            ? "free"
            : candidate.outlineItemType,
          listId: customDocumentId
            ? `planned-item-${group.headingName}-${customDocumentId}`
            : `planned-item-${group.headingName}-${candidateName}`,
        },
      ];
    }

    if (itemSteps.length === 0) {
      continue;
    }

    if (!headingExists) {
      steps.push({
        kind: "ensureHeading",
        headingName: group.headingName,
      });
    }
    steps.push(...itemSteps);
    plannedList = groupList;
  }

  for (const candidate of tailCandidates) {
    const candidateName = getOutlineCandidateItemName(candidate);
    if (!candidateName) continue;

    const customDocumentId = isInsertableCustomDocumentCandidate(candidate)
      ? getCustomDocumentId(candidate)
      : "";
    const stepKind = candidate.outlineItemType === "bible"
      ? "insertBibleAtEnd"
      : customDocumentId
        ? "insertCustomDocumentAtEnd"
        : "insertSongAtEnd";
    steps.push({ kind: stepKind, candidate });
    plannedList = [
      ...plannedList,
      {
        _id: customDocumentId || `planned-tail-${candidate.outlineItemType}-${candidateName}`,
        name: candidateName,
        type: customDocumentId ? "free" : candidate.outlineItemType,
        listId: customDocumentId
          ? `planned-tail-custom-document-${customDocumentId}`
          : `planned-tail-${candidate.outlineItemType}-${candidateName}`,
      },
    ];
  }

  return steps;
};

const ensureHeadingInList = async ({
  headingName,
  currentList,
  db,
}: {
  headingName: string;
  currentList: ServiceItem[];
  db: PouchDB.Database | undefined;
}) => {
  let headingIndex = findHeadingIndex(currentList, headingName);

  if (headingIndex !== -1) {
    return {
      newList: currentList,
      headingIndex,
      createdHeadingListId: undefined as string | undefined,
      listChanged: false,
    };
  }

  const result = await createNewHeading({
    name: headingName,
    list: currentList,
    db,
  });
  const headingItem: ServiceItem = {
    ...result,
    listId: generateRandomId(),
  };
  const newList = [...currentList, headingItem];
  headingIndex = newList.length - 1;

  return {
    newList,
    headingIndex,
    createdHeadingListId: headingItem.listId,
    listChanged: true,
  };
};

export const executeServicePlanningOutlineSyncStep = async ({
  step,
  currentList,
  libraryItems,
  db,
  bibleDb,
  defaultBibleBackground,
  defaultBibleMediaInfo,
  defaultBibleBackgroundBrightness,
  defaultBibleFontMode,
  defaultBibleVersion = DEFAULT_BIBLE_VERSION,
}: ExecuteServicePlanningOutlineStepArgs): Promise<ExecuteServicePlanningOutlineStepResult> => {
  const ensured =
    step.kind === "insertSongAtEnd" ||
    step.kind === "insertBibleAtEnd" ||
    step.kind === "insertCustomDocumentAtEnd"
      ? {
          newList: currentList,
          headingIndex: -1,
          createdHeadingListId: undefined as string | undefined,
          listChanged: false,
        }
      : await ensureHeadingInList({
          headingName: step.headingName,
          currentList,
          db,
        });

  if (step.kind === "ensureHeading") {
    return {
      newList: ensured.newList,
      inserted: 0,
      createdItems: [],
      listChanged: ensured.listChanged,
      activeListId: ensured.createdHeadingListId,
    };
  }

  let sourceItem: ServiceItem | null = null;
  const createdItems: ServiceItem[] = [];
  const currentItems = [...libraryItems];

  if (
    step.kind !== "insertSongAtEnd" &&
    step.kind !== "insertBibleAtEnd" &&
    step.kind !== "insertCustomDocumentAtEnd" &&
    isOutlineCandidatePresentInList(
      ensured.newList,
      step.headingName,
      step.candidate,
    )
  ) {
    return {
      newList: ensured.newList,
      inserted: 0,
      createdItems,
      listChanged: ensured.listChanged,
      activeListId: ensured.createdHeadingListId,
    };
  }

  if (
    (step.kind === "insertSong" || step.kind === "insertSongAtEnd") &&
    step.candidate.matchedLibraryItem
  ) {
    sourceItem = step.candidate.matchedLibraryItem;
  } else if (
    (step.kind === "insertBible" || step.kind === "insertBibleAtEnd") &&
    step.candidate.parsedRef
  ) {
    const createdBible = await createBibleItemFromParsedReference({
      parsedRef: step.candidate.parsedRef as ParsedBibleRef,
      db,
      bibleDb,
      libraryItems: currentItems,
      background: defaultBibleBackground,
      mediaInfo: defaultBibleMediaInfo,
      brightness: defaultBibleBackgroundBrightness,
      fontMode: defaultBibleFontMode,
      defaultVersion: resolveBibleVersion(defaultBibleVersion),
    });
    sourceItem = {
      _id: createdBible._id,
      name: createdBible.name,
      type: "bible",
      background: createdBible.background,
      listId: generateRandomId(),
    };
    createdItems.push(sourceItem);
  } else if (
    (step.kind === "insertCustomDocument" ||
      step.kind === "insertCustomDocumentAtEnd") &&
    isInsertableCustomDocumentCandidate(step.candidate)
  ) {
    const document = step.candidate.matchedLibraryItem;
    if (document?.type === "free") {
      sourceItem = itemDocumentToLibraryEntry(document);
    }
  }

  if (!sourceItem) {
    return {
      newList: ensured.newList,
      inserted: 0,
      createdItems,
      listChanged: ensured.listChanged,
      activeListId: ensured.createdHeadingListId,
    };
  }

  let insertAfter = ensured.headingIndex;
  for (let i = ensured.headingIndex + 1; i < ensured.newList.length; i++) {
    if (ensured.newList[i].type === "heading") break;
    insertAfter = i;
  }

  const outlineItem: ServiceItem = {
    ...sourceItem,
    listId: generateRandomId(),
  };
  const newList =
    step.kind === "insertSongAtEnd" ||
    step.kind === "insertBibleAtEnd" ||
    step.kind === "insertCustomDocumentAtEnd"
      ? [...ensured.newList, outlineItem]
      : [
          ...ensured.newList.slice(0, insertAfter + 1),
          outlineItem,
          ...ensured.newList.slice(insertAfter + 1),
        ];

  return {
    newList,
    inserted: 1,
    createdItems,
    listChanged: true,
    activeListId: outlineItem.listId,
  };
};

export const insertServicePlanningOutlineCandidates = async ({
  outlineCandidates,
  currentList,
  libraryItems,
  db,
  bibleDb,
  defaultBibleBackground,
  defaultBibleMediaInfo,
  defaultBibleBackgroundBrightness,
  defaultBibleFontMode,
  defaultBibleVersion = DEFAULT_BIBLE_VERSION,
}: InsertServicePlanningOutlineCandidatesArgs): Promise<InsertServicePlanningOutlineCandidatesResult> => {
  const steps = planServicePlanningOutlineSyncSteps(
    outlineCandidates,
    currentList,
  );

  if (steps.length === 0) {
    return {
      newList: currentList,
      inserted: 0,
      createdItems: [],
      listChanged: false,
    };
  }

  let newList = [...currentList];
  let inserted = 0;
  const createdItems: ServiceItem[] = [];
  let listChanged = false;

  for (const step of steps) {
    const result = await executeServicePlanningOutlineSyncStep({
      step,
      currentList: newList,
      libraryItems: [...libraryItems, ...createdItems],
      db,
      bibleDb,
      defaultBibleBackground,
      defaultBibleMediaInfo,
      defaultBibleBackgroundBrightness,
      defaultBibleFontMode,
      defaultBibleVersion,
    });

    newList = result.newList;
    inserted += result.inserted;
    createdItems.push(...result.createdItems);
    listChanged = listChanged || result.listChanged;
  }

  return { newList, inserted, createdItems, listChanged };
};
