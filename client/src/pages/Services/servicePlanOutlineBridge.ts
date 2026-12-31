import { itemDocumentToLibraryEntry } from "../../utils/itemLibrary";
/**
 * Converts a ServicePlan into real PouchDB outline items — the one piece of
 * this feature that touches the live show list, so it's kept narrow and
 * explicit. Call from the Controller's opt-in apply flow
 * (see useServicePlanOutlinePush.ts), not from the Teams plan editor.
 *
 * v1 scope, deliberately: insert-only, not two-way sync. What an element
 * becomes follows its attachment:
 *   - a library song → that song;
 *   - a scripture reference → a real Bible item built through the same
 *     `createBibleItemFromParsedReference` pipeline the Controller's import
 *     uses;
 *   - a "pending" song (lyrics captured but no song doc yet) → that attachment
 *     alone is skipped and reported, since there's no library doc to reference;
 *     everything else on the same element still goes out;
 *   - unattached elements and generic resources → no outline item.
 *
 * Idempotency is per attachment for non-song content: every item an element pushes
 * takes a listId derived from the element and what is attached to it (see
 * `outlineListIdFor`), so a re-push adds exactly the items that are missing
 * from the live list. That is what lets an element push its resolved songs now
 * and the one that was still unmatched later, and what stops a re-push from
 * duplicating an element's surviving items after the operator deleted one of
 * them. True update-in-place for an edited-then-re-pushed element
 * (repositioning it back under its original heading) is out of scope for v1.
 * Songs additionally use their library IDs to avoid automatic duplicates.
 */
import type PouchDB from "pouchdb-browser";
import type { BibleFontMode, DBItem, MediaType, ServiceItem } from "../../types";
import { createBibleItemFromParsedReference } from "../../utils/servicePlanningBibleImport";
import { parseBibleReference } from "../../integrations/servicePlanning/parseBibleReference";
import { richTextToPlainText } from "../../types/richText";
import type { ServicePlanningSectionRule } from "../../types/integrations";
import { resolveServicePlanningSection } from "../../integrations/servicePlanning/servicePlanningSectionResolution";
import type {
  ServicePlan,
  ServicePlanElement,
  ServicePlanScriptureReference,
} from "../../types/servicePlan";
import {
  getServicePlanCustomDocumentId,
  getServicePlanElementContentResources,
} from "../../types/servicePlan";
import { DEFAULT_BIBLE_VERSION, resolveBibleVersion } from "../../utils/bibleVersions";

export type ServicePlanOutlinePushResult = {
  /** New actionable content items to insert into resolved outline sections. */
  items: ServiceItem[];
  insertedCount: number;
  /** Titles of elements carrying an attachment that still can't be pushed. */
  skippedTitles: string[];
  unresolvedAttachments: { listId: string; title: string; reason: string }[];
  alreadyPresent: { listId: string; title: string }[];
  /** Successful outline-end insertions whose requested heading was missing. */
  placementFallbacks: ServicePlanOutlinePlacementFallback[];
};

export type ServicePlanOutlinePlacementIssue = {
  sectionName: string;
  headingName?: string;
  reason: "mapped-heading-missing" | "heading-removed";
};

export type ServicePlanOutlinePlacementFallback = ServicePlanOutlinePlacementIssue & {
  listId: string;
  title: string;
};

const findExistingListId = (
  currentList: ServiceItem[],
  listId: string | undefined,
): ServiceItem | undefined =>
  listId ? currentList.find((item) => item.listId === listId) : undefined;

const getPushedOutlineListIds = (element: ServicePlanElement): string[] =>
  element.pushedOutlineListIds?.length
    ? element.pushedOutlineListIds
    : element.pushedOutlineListId
      ? [element.pushedOutlineListId]
      : [];

/**
 * A push carried out before per-attachment ids existed stamped randomly
 * generated listIds, which say nothing about *what* they carry. So while one of
 * those is still on the list, the element is left alone entirely — re-deriving
 * its ids would push a second copy of everything it already added.
 */
const hasLegacyPushOnList = (
  list: ServiceItem[],
  element: ServicePlanElement,
): boolean =>
  getPushedOutlineListIds(element).some(
    (listId) =>
      !listId.startsWith(`${element.id}::`) && findExistingListId(list, listId),
  );

/**
 * The listId one attachment takes on the live list. Derived from the element
 * and what is attached rather than random, so a re-push can tell an item that
 * is already on screen from one that is genuinely new.
 *
 * Both halves are capped: these ids travel back to the server on the plan's
 * `pushedOutlineListIds`, which is a short text field that would silently
 * truncate a longer one — and a truncated id matches nothing, which is exactly
 * the duplicate this whole scheme exists to prevent. Element ids are short
 * random strings, so only an unusually long song id ever reaches the cap.
 */
const outlineListIdFor = (
  element: ServicePlanElement,
  key: string,
  occurrence: number,
): string =>
  `${element.id.slice(0, 60)}::${key.slice(0, 80)}${
    occurrence ? `::${occurrence}` : ""
  }`;

/** One item an element would put on the list, and the listId it would take. */
type PlannedOutlineItem =
  | { kind: "song"; listId: string; song: ServiceItem }
  | { kind: "scripture"; listId: string; scriptureRef: ServicePlanScriptureReference }
  | {
      kind: "custom-document";
      listId: string;
      document: Pick<DBItem, "_id" | "name" | "type">;
    };

type ElementOutlinePlan = {
  element: ServicePlanElement;
  title: string;
  planned: PlannedOutlineItem[];
  /** An attached song still has no library doc, so it can't be pushed yet. */
  hasUnresolvedAttachment: boolean;
  unresolvedAttachments: { listId: string; title: string; reason: string }[];
};

export type ServicePlanOutlineStep = {
  planned: PlannedOutlineItem;
  element: ElementOutlinePlan;
  sectionName: string;
  destination: ServicePlanOutlineDestination;
  placementFallback?: ServicePlanOutlinePlacementIssue;
};

export type ServicePlanOutlineDestination =
  | { kind: "heading"; listId: string; name: string }
  | { kind: "outline-end" };

export type ServicePlanOutlinePreviewEntry = {
  listId: string;
  title: string;
  sectionName: string;
  sectionId: string;
  status: "already-present" | "ready" | "unresolved";
  destination?: ServicePlanOutlineDestination;
  placementFallback?: ServicePlanOutlinePlacementIssue;
  reason?: string;
  songId?: string;
};

export type ServicePlanOutlinePlan = {
  previewEntries: ServicePlanOutlinePreviewEntry[];
  steps: ServicePlanOutlineStep[];
  skippedTitles: string[];
  unresolvedAttachments: { listId: string; title: string; reason: string }[];
};

/** Insert immediately before the next heading, or at the list end. */
export const insertServicePlanOutlineItem = (
  list: ServiceItem[],
  item: ServiceItem,
  destination: ServicePlanOutlineDestination,
): ServiceItem[] | null => {
  if (destination.kind === "outline-end") return [...list, item];
  const headingIndex = list.findIndex(
    (candidate) =>
      candidate.type === "heading" && candidate.listId === destination.listId,
  );
  if (headingIndex === -1) return null;
  let sectionEndIndex = list.length;
  for (let index = headingIndex + 1; index < list.length; index += 1) {
    if (list[index].type === "heading") {
      sectionEndIndex = index;
      break;
    }
  }
  return [
    ...list.slice(0, sectionEndIndex),
    item,
    ...list.slice(sectionEndIndex),
  ];
};

/**
 * What an element would push, worked out without touching the database so the
 * idempotency checks can be made before anything is created.
 */
const planElementOutlineItems = (
  element: ServicePlanElement,
  songs: ServiceItem[],
  customDocuments: Pick<DBItem, "_id" | "name" | "type">[],
  defaultBibleVersion: string,
): ElementOutlinePlan => {
  const title = richTextToPlainText(element.title).trim() || "Untitled";
  const planned: PlannedOutlineItem[] = [];
  let hasUnresolvedAttachment = false;
  const unresolvedAttachments: { listId: string; title: string; reason: string }[] = [];
  for (const [attachmentIndex, resource] of getServicePlanElementContentResources(element).entries()) {
    const occurrenceId = resource.id || `${resource.type}-${attachmentIndex}`;
    const listId = outlineListIdFor(element, `attachment:${occurrenceId}`, 0);
    if (resource.type === "song") {
      const storedSongRef = resource.data?.songRef;
      const songRef = storedSongRef && typeof storedSongRef === "object"
        ? storedSongRef as { kind?: string; songId?: string; songName?: string; title?: string }
        : null;
      const linkedSongId = songRef?.kind === "library"
        ? String(songRef.songId || "").trim()
        : typeof resource.data?.songId === "string"
          ? resource.data.songId.trim()
          : "";
      const linkedSong = linkedSongId
        ? songs.find((candidate) => candidate._id === linkedSongId && candidate.type === "song")
        : null;
      if (linkedSong) {
        planned.push({ kind: "song", listId, song: linkedSong });
        continue;
      }
      // A saved-plan link is authoritative. Never substitute a same-titled
      // song when its id is missing or no longer resolves.
      hasUnresolvedAttachment = true;
      const attachmentTitle = resource.title || songRef?.songName || songRef?.title || title;
      unresolvedAttachments.push({ listId, title: attachmentTitle, reason: linkedSongId
        ? `Linked song "${attachmentTitle}" was not found in the library (ID: ${linkedSongId}).`
        : `Linked song "${attachmentTitle}" has no available library reference (attachment: ${occurrenceId}).` });
      continue;
    }
    if (resource.type === "scripture") {
      const storedReference = resource.data?.scripture ?? resource.data?.scriptureRef;
      const scriptureRef = storedReference && typeof storedReference === "object"
        ? storedReference as ServicePlanScriptureReference
        : resource.data && typeof resource.data.book === "string"
            ? resource.data as unknown as ServicePlanScriptureReference
            : undefined;
      const parsedReference = scriptureRef?.book && scriptureRef.chapter
        ? parseBibleReference(
            `${scriptureRef.book} ${scriptureRef.chapter}${scriptureRef.verseRange ? `:${scriptureRef.verseRange}` : ""}`,
            defaultBibleVersion,
          )
        : null;
      const [startVerse, endVerse = startVerse] = parsedReference?.verseRange.split("-").map(Number) ?? [];
      const validRange = !parsedReference?.verseRange || (startVerse >= 1 && endVerse >= startVerse);
      if (parsedReference && Number(parsedReference.chapter) >= 1 && validRange && scriptureRef) {
        planned.push({
          kind: "scripture",
          listId,
          scriptureRef: {
            ...parsedReference,
            label: scriptureRef.label,
            version: resolveBibleVersion(
              scriptureRef.version || parsedReference.version || defaultBibleVersion,
            ).toUpperCase(),
          },
        });
      } else {
        hasUnresolvedAttachment = true;
        unresolvedAttachments.push({ listId, title: resource.title || title, reason: `Scripture reference "${resource.title || title}" could not be resolved (attachment: ${occurrenceId}).` });
      }
      continue;
    }
    if (resource.type === "custom-document") {
      const documentId = getServicePlanCustomDocumentId(resource);
      const document = customDocuments.find(
        (candidate) => candidate._id === documentId && candidate.type === "free",
      );
      if (!documentId || !document) {
        hasUnresolvedAttachment = true;
        unresolvedAttachments.push({ listId, title: resource.title || title, reason: `Linked custom document "${resource.title || title}" is no longer available (${documentId ? `ID: ${documentId}` : `attachment: ${occurrenceId}`}).` });
        continue;
      }
      planned.push({ kind: "custom-document", listId, document });
      continue;
    }
    // Generic resources, URLs, attachments and text fields are not outline
    // documents. Only explicit references above are actionable here.
  }

  return { element, title, planned, hasUnresolvedAttachment, unresolvedAttachments };
};

/** The planned items not already on the list — what a push would really add. */
export const isServicePlanItemAlreadyInOutline = (list: ServiceItem[], planned: PlannedOutlineItem): boolean =>
  planned.kind === "song"
    ? list.some((item) => item.type === "song" && item._id === planned.song._id)
    : !!findExistingListId(list, planned.listId);

export const availableSongOutlineListId = (list: ServiceItem[], listId: string): string => {
  let available = listId;
  let suffix = 1;
  while (findExistingListId(list, available)) available = `${listId}::${suffix++}`;
  return available;
};

export const buildServicePlanOutlineItem = async ({
  step,
  list,
  db,
  bibleDb,
  background = "",
  mediaInfo,
  brightness = 100,
  fontMode = "fit",
  defaultBibleVersion = DEFAULT_BIBLE_VERSION,
}: {
  step: ServicePlanOutlineStep;
  list: ServiceItem[];
  db: PouchDB.Database | undefined;
  bibleDb: PouchDB.Database | undefined;
  background?: string;
  mediaInfo?: MediaType;
  brightness?: number;
  fontMode?: BibleFontMode;
  defaultBibleVersion?: string;
}): Promise<ServiceItem> => {
  const { planned } = step;
  if (planned.kind === "song") {
    return {
      ...planned.song,
      listId: planned.listId,
    };
  }

  if (planned.kind === "scripture") {
    const { scriptureRef } = planned;
    const created = await createBibleItemFromParsedReference({
      parsedRef: {
        book: scriptureRef.book,
        chapter: scriptureRef.chapter,
        verseRange: scriptureRef.verseRange,
        version: scriptureRef.version,
      },
      db,
      bibleDb,
      libraryItems: list,
      background,
      mediaInfo,
      brightness,
      fontMode,
      defaultVersion: resolveBibleVersion(defaultBibleVersion),
    });
    return {
      ...itemDocumentToLibraryEntry(created),
      listId: planned.listId,
    };
  }

  if (planned.kind === "custom-document") {
    return {
      ...itemDocumentToLibraryEntry(planned.document),
      listId: planned.listId,
    };
  }

  throw new Error("Unsupported service plan outline item");
};

export const planServicePlanOutlineItems = ({
  plan,
  currentList,
  songs,
  customDocuments = [],
  sectionRules = [],
  defaultBibleVersion = DEFAULT_BIBLE_VERSION,
}: {
  plan: ServicePlan;
  currentList: ServiceItem[];
  /** The song library as it stands now, for re-checking unmatched imports.
   * Required rather than defaulted: omitting it silently drops songs. */
  songs: ServiceItem[];
  /** Current church free-form library, used to resolve custom-document refs. */
  customDocuments?: Pick<DBItem, "_id" | "name" | "type">[];
  sectionRules?: ServicePlanningSectionRule[];
  defaultBibleVersion?: string;
}): ServicePlanOutlinePlan => {
  const steps: ServicePlanOutlineStep[] = [];
  const previewEntries: ServicePlanOutlinePreviewEntry[] = [];
  const skippedTitles: string[] = [];
  const unresolvedAttachments: ServicePlanOutlinePlan["unresolvedAttachments"] = [];
  let workingList = [...currentList];

  for (const section of plan.sections) {
    const placement = resolveServicePlanningSection({
      sectionName: section.name,
      sectionRules,
      outline: workingList,
    });
    const elementPlans = section.elements.map((element) =>
      planElementOutlineItems(
        element,
        songs,
        customDocuments,
        resolveBibleVersion(defaultBibleVersion),
      ),
    );

    // A song with nothing behind it in the library is the operator's to fix, so
    // it is reported whether or not the rest of the element gets pushed.
    for (const elementPlan of elementPlans) {
      if (elementPlan.hasUnresolvedAttachment) {
        skippedTitles.push(elementPlan.title);
        unresolvedAttachments.push(...elementPlan.unresolvedAttachments);
      }
    }

    const sectionSteps: ServicePlanOutlineStep[] = [];
    for (const elementPlan of elementPlans) {
      const legacyPresent = hasLegacyPushOnList(workingList, elementPlan.element);
      const destination: ServicePlanOutlineDestination = placement.heading
        ? { kind: "heading", listId: placement.heading.listId, name: placement.heading.name }
        : { kind: "outline-end" };
      const placementFallback = !placement.heading && placement.rule && placement.issue
        ? { ...placement.issue, reason: "mapped-heading-missing" as const }
        : undefined;
      for (const candidate of elementPlan.planned) {
        const planned = candidate.kind === "song" && !isServicePlanItemAlreadyInOutline(workingList, candidate)
          ? { ...candidate, listId: availableSongOutlineListId(workingList, candidate.listId) }
          : candidate;
        const alreadyPresent = legacyPresent || isServicePlanItemAlreadyInOutline(workingList, planned);
        previewEntries.push({
          listId: planned.listId,
          title: planned.kind === "song" ? planned.song.name
            : planned.kind === "custom-document" ? planned.document.name
              : planned.scriptureRef.label || `${planned.scriptureRef.book} ${planned.scriptureRef.chapter}${planned.scriptureRef.verseRange ? `:${planned.scriptureRef.verseRange}` : ""}`,
          sectionName: section.name,
          sectionId: section.id,
          status: alreadyPresent ? "already-present" : "ready",
          ...(planned.kind === "song" ? { songId: planned.song._id } : {}),
          destination,
          placementFallback,
        });
        if (alreadyPresent) continue;
        const step = {
          planned,
          element: elementPlan,
          sectionName: section.name,
          ...(!placement.heading && placement.rule && placement.issue
            ? { placementFallback: { ...placement.issue, reason: "mapped-heading-missing" as const } }
            : {}),
          destination: placement.heading
            ? {
                kind: "heading" as const,
                listId: placement.heading.listId,
                name: placement.heading.name,
              }
            : { kind: "outline-end" as const },
        } satisfies ServicePlanOutlineStep;
        sectionSteps.push(step);
        const simulatedItem: ServiceItem = {
          _id:
            planned.kind === "song"
              ? planned.song._id
              : planned.kind === "custom-document"
                ? planned.document._id
                : `planned:${planned.listId}`,
          name:
            planned.kind === "song"
              ? planned.song.name
              : planned.kind === "custom-document"
                ? planned.document.name
                : elementPlan.title,
          type:
            planned.kind === "song"
              ? "song"
              : planned.kind === "custom-document"
                ? "free"
                : "bible",
          listId: planned.listId,
        };
        const inserted = insertServicePlanOutlineItem(workingList, simulatedItem, step.destination);
        if (inserted) workingList = inserted;
      }
      previewEntries.push(...elementPlan.unresolvedAttachments.map((attachment) => ({
        ...attachment, sectionName: section.name, sectionId: section.id, status: "unresolved" as const,
      })));
    }
    if (sectionSteps.length) steps.push(...sectionSteps);
  }

  return { steps, skippedTitles, previewEntries, unresolvedAttachments };
};

/** Resolve placement against the latest outline, including a heading removed during a build. */
export const placeServicePlanOutlineItem = (
  list: ServiceItem[],
  item: ServiceItem,
  step: ServicePlanOutlineStep,
): { list: ServiceItem[]; fallback?: ServicePlanOutlinePlacementFallback } => {
  const inserted = insertServicePlanOutlineItem(list, item, step.destination);
  const issue = inserted ? step.placementFallback : {
    sectionName: step.sectionName,
    ...(step.destination.kind === "heading" ? { headingName: step.destination.name } : {}),
    reason: "heading-removed" as const,
  };
  return {
    list: inserted ?? [...list, item],
    ...(issue ? { fallback: { ...issue, listId: item.listId, title: item.name } } : {}),
  };
};

export const buildServicePlanOutlineItems = async ({
  plan,
  currentList,
  db,
  bibleDb,
  songs,
  background,
  mediaInfo,
  brightness,
  fontMode,
  customDocuments = [],
  sectionRules = [],
  defaultBibleVersion = DEFAULT_BIBLE_VERSION,
  isContextCurrent = () => true,
}: {
  plan: ServicePlan;
  currentList: ServiceItem[];
  db: PouchDB.Database | undefined;
  bibleDb?: PouchDB.Database | undefined;
  songs: ServiceItem[];
  background?: string;
  mediaInfo?: MediaType;
  brightness?: number;
  fontMode?: BibleFontMode;
  customDocuments?: Pick<DBItem, "_id" | "name" | "type">[];
  sectionRules?: ServicePlanningSectionRule[];
  defaultBibleVersion?: string;
  isContextCurrent?: () => boolean;
}): Promise<ServicePlanOutlinePushResult> => {
  const assertCurrentContext = () => {
    if (!isContextCurrent()) {
      throw new Error("The selected outline changed before the service plan could be imported.");
    }
  };
  const planned = planServicePlanOutlineItems({
    plan,
    currentList,
    songs,
    customDocuments,
    sectionRules,
    defaultBibleVersion,
  });
  const items: ServiceItem[] = [];
  const placementFallbacks: ServicePlanOutlinePlacementFallback[] = [];
  let workingList = currentList;
  for (const step of planned.steps) {
    assertCurrentContext();
    // eslint-disable-next-line no-await-in-loop -- build and append in content order
    const item = await buildServicePlanOutlineItem({
      step,
      list: workingList,
      db,
      bibleDb,
      background,
      mediaInfo,
      brightness,
      fontMode,
      defaultBibleVersion,
    });
    assertCurrentContext();
    const placed = placeServicePlanOutlineItem(workingList, item, step);
    items.push(item);
    if (placed.fallback) placementFallbacks.push(placed.fallback);
    workingList = placed.list;
  }
  assertCurrentContext();
  return { items, insertedCount: items.length, skippedTitles: planned.skippedTitles, placementFallbacks,
    unresolvedAttachments: planned.unresolvedAttachments,
    alreadyPresent: planned.previewEntries.filter((entry) => entry.status === "already-present") };
};
