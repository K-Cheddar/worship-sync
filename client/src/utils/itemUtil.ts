import { DEFAULT_FONT_PX, DEFAULT_TITLE_FONT_PX } from "../constants";
import { SERVICE_TIME_COUNTDOWN_ID } from "../constants/nextServiceTimer";
import {
  Arrangment,
  FormattedLyrics,
  SongOrder,
  ItemState,
  MediaType,
  ServiceItem,
  DBItem,
  DBHeading,
  verseType,
  ItemList,
  DBItemListDetails,
  TimerType,
  TimerStatus,
  BibleFontMode,
  BibleInfo,
  OverflowMode,
  ItemListDetails,
  DBOverlay,
  SongMetadata,
  ShouldSendTo,
  SlideMediaSource,
} from "../types";
import generateRandomId from "./generateRandomId";
import {
  inferLyricsSections,
  tryParseSectionLabel,
} from "./lyricsSectionInference";
import { applyPouchAudit } from "./pouchAudit";
import { normalizeItemSlides } from "./activeItemSlides";
import {
  createSong,
  isPouchNotFoundError,
  loadItemWithSongHydration,
} from "./songPersistence";
import { formatBible, formatFree, formatSong } from "./overflow";
import { createNewSlide } from "./slideCreation";
import { sortNamesInList } from "./sort";
import { DEFAULT_OUTLINE_SCOPE } from "./outlineScope";
import { trackBibleDocumentActivity } from "./contentReplicationActivity";

type CreateSectionsType = {
  formattedLyrics?: FormattedLyrics[];
  songOrder?: SongOrder[];
  unformattedLyrics: string;
};

const WRAPPED_LABEL_RE = /^[[(]([^\])]*)[\])]$/;

/**
 * Strips parenthetical ad-libs from lyrics/text.
 * Inline phrases (e.g. "Praises (Only You)" -> "Praises") are removed from the line.
 * Whole-line parentheticals are kept only when they are chart section labels
 * (e.g. "(Chorus)"); spoken ad-lib lines like "(Somebody think about it)" are dropped.
 */
export const removeParentheticalPhrases = (text: string): string =>
  text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (WRAPPED_LABEL_RE.test(trimmed)) {
        if (tryParseSectionLabel(trimmed) !== null) {
          return line;
        }
        return "";
      }
      return line
        .replace(/\s*\([^()]*\)/g, "")
        .replace(/ {2,}/g, " ")
        .trim();
    })
    .join("\n");

export const createSections = ({
  formattedLyrics,
  songOrder,
  unformattedLyrics,
}: CreateSectionsType): {
  formattedLyrics: FormattedLyrics[];
  songOrder: SongOrder[];
} => {
  const newLyrics: FormattedLyrics[] = formattedLyrics
    ? [...formattedLyrics]
    : [];
  const newSongOrder: SongOrder[] = songOrder ? [...songOrder] : [];

  const parsedSections = inferLyricsSections(unformattedLyrics);

  for (const { type, words } of parsedSections) {
    const name = type + " " + (newLyrics.length === 0 ? "" : newLyrics.length);

    if (words === "") {
      // Empty-content label → repeat the most recently defined section of this type
      const existing = [...newLyrics].reverse().find((e) => e.type === type);
      if (existing) {
        newSongOrder.push({ name: existing.name, id: generateRandomId() });
      }
      continue;
    }

    const index = newLyrics.findIndex((e) => e.words === words);
    if (index === -1) {
      newLyrics.push({
        type,
        name,
        words,
        id: generateRandomId(),
        slideSpan: 1,
      });
      newSongOrder.push({ name, id: generateRandomId() });
    } else {
      newSongOrder.push({
        name: newLyrics[index].name,
        id: generateRandomId(),
      });
    }
  }

  return { formattedLyrics: newLyrics, songOrder: newSongOrder };
};

type CreateNewSongType = {
  formattedLyrics: FormattedLyrics[];
  songOrder: SongOrder[];
  name: string;
  list: ServiceItem[];
  db: PouchDB.Database | undefined;
  background: string;
  mediaInfo?: MediaType;
  brightness: number;
  songMetadata?: SongMetadata | null;
  shouldSendTo?: ShouldSendTo;
  /** Stable per draft, retained across retries after an interrupted local write. */
  songId?: string;
};

export const createNewSong = async ({
  name,
  formattedLyrics,
  songOrder,
  list,
  db,
  background,
  mediaInfo,
  brightness,
  songMetadata,
  shouldSendTo,
  songId: requestedSongId,
}: CreateNewSongType): Promise<ItemState> => {
  const arrangements: Arrangment[] = [
    {
      name: "Master",
      formattedLyrics,
      songOrder,
      id: generateRandomId(),
      slides: [
        createNewSlide({
          type: "Title",
          fontSize: DEFAULT_TITLE_FONT_PX,
          textBoxHeight: 55,
          words: ["", name],
          background,
          mediaInfo,
          brightness,
        }),
        createNewSlide({
          type: "Blank",
          fontSize: DEFAULT_FONT_PX,
          textBoxHeight: 55,
          words: [""],
          background,
          mediaInfo,
          brightness,
        }),
      ],
    },
  ];

  const songId = requestedSongId || `song-${generateRandomId()}`;

  const newItem: ItemState = {
    name,
    type: "song",
    _id: songId,
    background:
      mediaInfo?.type === "video" ? mediaInfo?.placeholderImage : background,
    selectedArrangement: 0,
    selectedSlide: 0,
    selectedBox: 1,
    slides: [],
    shouldSkipTitle: false,
    arrangements,
    shouldSendTo: shouldSendTo ?? {
      projector: true,
      monitor: true,
      stream: true,
    },
    songMetadata: songMetadata || undefined,
  };

  const item = formatSong(newItem);

  const _item = await createNewItemInDb({ item, db });

  return _item;
};

export const createItemFromProps = ({
  name,
  type,
  _id,
  selectedArrangement,
  shouldSkipTitle,
  arrangements,
  selectedSlide,
  selectedBox,
  slides,
  songMetadata,
}: Partial<ItemState>): ItemState => {
  const item: ItemState = {
    name: name || "",
    type: type || "song",
    _id: _id || generateRandomId(),
    selectedArrangement: selectedArrangement || 0,
    shouldSkipTitle,
    arrangements: arrangements || [],
    selectedSlide: selectedSlide || 0,
    selectedBox: selectedBox || 1,
    slides: slides || [],
    shouldSendTo: {
      projector: true,
      monitor: true,
      stream: true,
    },
    songMetadata,
  };

  return item;
};

type CreateNewBibleType = {
  name: string;
  book: string;
  chapter: string;
  version: string;
  verses: verseType[];
  db: PouchDB.Database | undefined;
  list: ServiceItem[];
  background: string;
  mediaInfo?: MediaType;
  brightness: number;
  fontMode: BibleFontMode;
};

export const createNewBible = async ({
  name,
  book,
  chapter,
  version,
  verses,
  db,
  list,
  background,
  mediaInfo,
  brightness,
  fontMode,
}: CreateNewBibleType): Promise<ItemState> => {
  // Bible display names stay canonical across imports; only IDs gain suffixes.
  // Checking names can reuse a suffixed document and discard the new slides.
  const _id = makeUnique({ value: name, property: "_id", list });

  const newItem: ItemState = {
    name,
    type: "bible",
    _id,
    selectedArrangement: 0,
    shouldSkipTitle: false,
    arrangements: [],
    selectedSlide: 1,
    selectedBox: 1,
    slides: [],
    shouldSendTo: {
      projector: true,
      monitor: true,
      stream: true,
    },
    background:
      mediaInfo?.type === "video" ? mediaInfo?.placeholderImage : background,
  };

  const item = formatBibleFromScratch({
    item: newItem,
    book,
    chapter,
    version,
    verses,
    mode: fontMode,
    background,
    mediaInfo,
    brightness,
  });

  const endBibleDocumentActivity = db?.name
    ? trackBibleDocumentActivity(db.name)
    : null;
  try {
    return await createNewItemInDb({ item, db });
  } finally {
    endBibleDocumentActivity?.();
  }
};

type FormatBibleFromScratchType = {
  item: ItemState;
  book: string;
  chapter: string;
  version: string;
  verses: verseType[];
  mode: BibleFontMode;
  background: string;
  mediaInfo?: MediaType;
  brightness?: number;
  /** When true, keeps existing box layout (e.g. when changing version). */
  preserveLayout?: boolean;
};

export const formatBibleFromScratch = ({
  item,
  book,
  chapter,
  version,
  verses,
  mode,
  background,
  mediaInfo,
  brightness,
  preserveLayout,
}: FormatBibleFromScratchType): ItemState =>
  formatBible({
    item,
    mode,
    verses,
    book,
    chapter,
    version,
    background,
    mediaInfo,
    brightness,
    isNew: !preserveLayout,
  });

export const getBibleVerseRange = (
  bibleInfo: BibleInfo | undefined,
): { startVerse: number; endVerse: number } => {
  if (!bibleInfo?.verses?.length) return { startVerse: 0, endVerse: 0 };
  return {
    startVerse: bibleInfo.verses[0].index,
    endVerse: bibleInfo.verses[bibleInfo.verses.length - 1].index,
  };
};

export const getBibleItemName = (
  book: string,
  chapter: string,
  verses: verseType[],
  version: string,
): string => {
  if (!verses?.length) return `${book} ${chapter} ${version.toUpperCase()}`;
  const startName = verses[0].name;
  const endName = verses[verses.length - 1].name;
  const verseRange =
    startName === endName ? startName : `${startName} - ${endName}`;
  return `${book} ${chapter}:${verseRange} ${version.toUpperCase()}`;
};

export const buildBibleOpenAtSearchParams = (
  bibleInfo: BibleInfo | undefined,
): URLSearchParams | null => {
  if (!bibleInfo?.book || !bibleInfo?.chapter || !bibleInfo?.version)
    return null;
  return new URLSearchParams({
    book: bibleInfo.book,
    chapter: bibleInfo.chapter,
    version: bibleInfo.version,
  });
};

type FormatBibleItemForVersionType = {
  item: ItemState;
  newVersion: string;
  newVerses: verseType[];
};
export const formatBibleItemForVersion = ({
  item,
  newVersion,
  newVerses,
}: FormatBibleItemForVersionType): ItemState | null => {
  const bibleInfo = item.bibleInfo;
  if (!bibleInfo?.book || !bibleInfo?.chapter) return null;
  const { startVerse, endVerse } = getBibleVerseRange(bibleInfo);
  const versesToUse = newVerses.filter(
    (v) => v.index >= startVerse && v.index <= endVerse,
  );
  const verses = versesToUse.length ? versesToUse : newVerses;
  const newName = getBibleItemName(
    bibleInfo.book,
    bibleInfo.chapter,
    verses,
    newVersion,
  );
  const firstBox = item.slides?.[0]?.boxes?.[0];
  const existingSlides = item.slides ?? [];
  const slidesToUse =
    existingSlides.length > 0
      ? existingSlides.map((slide, i) =>
          i === 0 && slide.boxes?.[1]
            ? {
                ...slide,
                boxes: slide.boxes.map((b, j) =>
                  j === 1 ? { ...b, words: newName } : b,
                ),
              }
            : slide,
        )
      : [];
  return formatBibleFromScratch({
    item: { ...item, name: newName, slides: slidesToUse },
    book: bibleInfo.book,
    chapter: bibleInfo.chapter,
    version: newVersion,
    verses,
    mode: bibleInfo.fontMode,
    background: firstBox?.background ?? item.background ?? "",
    mediaInfo: firstBox?.mediaInfo,
    brightness: firstBox?.brightness,
    preserveLayout: slidesToUse.length > 0,
  });
};

type updateFormattedSectionsType = {
  formattedLyrics: FormattedLyrics[];
  songOrder: SongOrder[];
};

export const updateFormattedSections = ({
  formattedLyrics: _formattedLyrics,
  songOrder: _songOrder,
}: updateFormattedSectionsType) => {
  const formattedLyrics = [..._formattedLyrics];
  let songOrder = _songOrder.length > 0 ? [..._songOrder] : [];

  const sections: string[] = [];
  const sectionUpdates: any = {};
  const sectionCounter: any = {};

  for (let i = 0; i < formattedLyrics.length; i++) {
    if (formattedLyrics[i].type in sectionCounter) {
      sectionCounter[formattedLyrics[i].type] += 1;
      sectionCounter[formattedLyrics[i].type + "_counter"] += 1;
    } else {
      sectionCounter[formattedLyrics[i].type] = 1;
      sectionCounter[formattedLyrics[i].type + "_counter"] = 0;
    }
  }

  for (let i = 0; i < formattedLyrics.length; i++) {
    const type = formattedLyrics[i].type;
    const max = sectionCounter[type];
    const counter = sectionCounter[type + "_counter"];
    let name;

    if (max === 1) {
      name = type;
    } else {
      name = type + " " + (max - counter);
      sectionCounter[type + "_counter"] -= 1;
    }

    sectionUpdates[formattedLyrics[i].name] = {
      newName: name,
      changed: formattedLyrics[i].name !== name,
    };
    const copiedLyric = { ...formattedLyrics[i] };
    copiedLyric.name = name;
    formattedLyrics[i] = copiedLyric;
    sections.push(name);
  }

  for (let i = 0; i < songOrder.length; i++) {
    const section = songOrder[i];
    if (sectionUpdates[section.name] && sectionUpdates[section.name].changed) {
      const songOrderObj = { ...songOrder[i] };
      songOrderObj.name = sectionUpdates[section.name].newName;
      songOrder[i] = songOrderObj;
    }
  }

  if (songOrder.length === 0) {
    songOrder = sections.map((section) => {
      return {
        name: section,
        id: generateRandomId(),
      };
    });
  }

  const sortedFormattedLyrics = sortNamesInList(formattedLyrics);

  return {
    formattedLyrics: sortedFormattedLyrics,
    songOrder,
  };
};

type CreateNewFreeFormType = {
  id?: string;
  name: string;
  text: string;
  list: ServiceItem[];
  db: PouchDB.Database | undefined;
  background: string;
  brightness: number;
  mediaInfo?: MediaType;
  mediaSource?: SlideMediaSource;
  /** When set, replaces the default single slide (e.g. multi-page Canva import). */
  slideDefs?: Array<{
    name?: string;
    background: string;
    mediaInfo?: MediaType;
    mediaSource?: SlideMediaSource;
  }>;
  overflow?: OverflowMode;
  /** When true, first slide body stays empty (no `text || name` fallback). */
  emptyBodyText?: boolean;
  /** When true, creates a custom item without an initial slide. */
  emptyItem?: boolean;
  shouldSendTo?: ShouldSendTo;
};

export const createNewFreeForm = async ({
  id,
  name,
  text,
  list,
  db,
  background,
  mediaInfo,
  mediaSource,
  slideDefs,
  brightness,
  overflow = "fit",
  emptyBodyText = false,
  emptyItem = false,
  shouldSendTo,
}: CreateNewFreeFormType): Promise<ItemState> => {
  const _name = makeUnique({ value: name, property: "name", list });
  const bodyWords: [string, string] = emptyBodyText
    ? ["", ""]
    : ["", text || name];
  const resolvedMediaSource =
    mediaSource ??
    (mediaInfo?.localVideoInput?.kind === "local-video-input"
      ? mediaInfo.localVideoInput
      : undefined);
  const slideNameFromInput = resolvedMediaSource?.label?.trim();
  let slides: ItemState["slides"] = [];
  if (!emptyItem) {
    if (slideDefs && slideDefs.length > 0) {
      slides = slideDefs.map((def, index) => {
        const slide = createNewSlide({
          type: "Section",
          name: def.name || `Page ${index + 1}`,
          fontSize: DEFAULT_FONT_PX,
          words: index === 0 ? bodyWords : ["", ""],
          background: def.background,
          mediaInfo: def.mediaInfo,
          mediaSource: def.mediaSource,
          brightness,
          overflow,
          shouldKeepAspectRatio: Boolean(def.mediaInfo || def.mediaSource),
        });
        // Media-created custom slides start without a visible text body.
        slide.boxes[1].words = "";
        return slide;
      });
    } else {
      slides = [
        createNewSlide({
          type: "Section",
          name: slideNameFromInput || "Section 1",
          fontSize: DEFAULT_FONT_PX,
          words: bodyWords,
          background: resolvedMediaSource ? "" : background,
          mediaInfo: resolvedMediaSource ? undefined : mediaInfo,
          mediaSource: resolvedMediaSource,
          brightness,
          overflow,
          shouldKeepAspectRatio: Boolean(mediaInfo || resolvedMediaSource),
        }),
      ];
    }
  }
  const firstBackground = slides[0]?.boxes[0]?.background || background;
  const listBackground = getServiceItemListBackgroundPatch({
    background: firstBackground,
    mediaInfo: resolvedMediaSource ? undefined : mediaInfo,
  });
  const newItem: ItemState = {
    name: _name,
    type: "free",
    _id: id || _name,
    selectedArrangement: 0,
    selectedSlide: 0,
    selectedBox: 1,
    background: listBackground.background,
    slides,
    arrangements: [],
    shouldSendTo: shouldSendTo ?? {
      projector: true,
      monitor: true,
      stream: true,
    },
  };

  const formattedItem =
    emptyItem || (resolvedMediaSource && emptyBodyText)
      ? newItem
      : formatFree(newItem);

  const item = await createNewItemInDb({ item: formattedItem, db });

  return item;
};

type CreateNewTimerType = {
  name: string;
  list: ServiceItem[];
  db: PouchDB.Database | undefined;
  hostId: string;
  duration: number;
  countdownTime: string;
  timerType: TimerType;
  background: string;
  mediaInfo?: MediaType;
  brightness: number;
  shouldSendTo?: ShouldSendTo;
};

export const createNewTimer = async ({
  name,
  list,
  db,
  hostId,
  duration,
  countdownTime,
  timerType,
  background,
  mediaInfo,
  brightness,
  shouldSendTo,
}: CreateNewTimerType): Promise<ItemState> => {
  const _name = makeUnique({ value: name, property: "name", list });

  // Calculate end time for timer type
  const endTime =
    timerType === "timer" && duration
      ? new Date(Date.now() + duration * 1000).toISOString()
      : undefined;

  // Default timer color (white)
  const defaultTimerColor = "#ffffff";

  // Create first slide with timer
  const timerSlide = createNewSlide({
    type: "Section",
    fontSize: DEFAULT_TITLE_FONT_PX,
    words: ["", "{{timer}}"],
    background,
    mediaInfo,
    brightness,
  });

  // Create second slide with "Please wrap up now" where "now" is in timer color
  // Use Zero Width Non-Joiner (\u200C) to mark "now" for special styling
  const wrapUpSlide = createNewSlide({
    type: "Section",
    fontSize: DEFAULT_TITLE_FONT_PX,
    words: ["", "Please wrap up \u200Cnow\u200C"],
    background,
    mediaInfo,
    brightness,
  });

  const newItem: ItemState = {
    name: _name,
    type: "timer",
    _id: _name,
    selectedArrangement: 0,
    selectedSlide: 0,
    selectedBox: 1,
    background:
      mediaInfo?.type === "video" ? mediaInfo?.placeholderImage : background,
    slides: [timerSlide, wrapUpSlide],
    arrangements: [],
    timerInfo: {
      hostId: hostId,
      duration,
      countdownTime,
      timerType,
      status: "stopped" as TimerStatus,
      isActive: false,
      remainingTime: duration || 0,
      id: _name,
      name: name,
      startedAt: undefined,
      endTime,
      showMinutesOnly: false,
      color: defaultTimerColor,
    },
    shouldSendTo: shouldSendTo ?? {
      projector: false,
      monitor: true,
      stream: false,
    },
  };

  const item = await createNewItemInDb({ item: newItem, db });

  return item;
};

type MakeUniqueType = {
  value: string;
  property: string;
  list: any[];
};

export const makeUnique = ({ value, property, list }: MakeUniqueType) => {
  const element = list.find((e) => e[property] === value);

  if (element) {
    let counter = 1;
    while (true) {
      const _count = counter;
      if (list.find((e) => e[property] === value + ` (${_count})`)) ++counter;
      else {
        return value + ` (${_count})`;
      }
    }
  } else return value;
};

type CreateNewItemInDbType = {
  item: ItemState;
  db: PouchDB.Database | undefined;
};

type CreatedItemState = ItemState & Pick<DBItem, "_rev">;

/** Share one in-flight custom-item retry across repeated local clicks. */
export async function runCanvaCustomItemCreationOnce<T>(
  inFlight: Map<string, Promise<T>>,
  idempotencyKey: string | undefined,
  create: () => Promise<T>,
): Promise<T> {
  if (!idempotencyKey) return create();
  const existing = inFlight.get(idempotencyKey);
  if (existing) return existing;
  const creation = create();
  inFlight.set(idempotencyKey, creation);
  try {
    return await creation;
  } finally {
    if (inFlight.get(idempotencyKey) === creation) inFlight.delete(idempotencyKey);
  }
}

export const createNewItemInDb = async ({
  item,
  db,
}: CreateNewItemInDbType): Promise<CreatedItemState> => {
  if (!db) return item;
  try {
    const response = await loadItemWithSongHydration(db, item._id);
    const normalized = response.type === "song"
      ? response
      : normalizeItemSlides(response);
    return {
      ...item,
      ...normalized,
      _id: response._id,
      name: response.name,
    } as CreatedItemState;
  } catch (error) {
    if (!isPouchNotFoundError(error)) throw error;
    const now = new Date().toISOString();
    const newDoc: DBItem = { ...item, createdAt: now, updatedAt: now };
    // Do not return a newly-created item until its local database write has
    // completed. Callers such as Service Plan's "Create and attach" flow use
    // this resolution as their signal that a library reference is durable.
    if (newDoc.type === "song") {
      const saved = await createSong(db, newDoc);
      return { ...item, ...saved, _rev: saved._rev } as CreatedItemState;
    } else {
      const doc = applyPouchAudit(null, newDoc, { isNew: true });
      await db.put(doc);
    }
    return item;
  }
};

type CreateNewHeadingType = {
  name: string;
  list: ServiceItem[];
  db: PouchDB.Database | undefined;
};

export type NewHeadingResult = {
  name: string;
  _id: string;
  type: "heading";
};

export const createNewHeading = async ({
  name,
  list,
  db,
}: CreateNewHeadingType): Promise<NewHeadingResult> => {
  const _name = makeUnique({ value: name, property: "name", list });
  const _id = `heading-${generateRandomId()}`;

  const doc: DBHeading = {
    _id,
    name: _name,
    type: "heading",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  if (db) {
    await db.put(doc);
  }

  return { name: _name, _id, type: "heading" };
};

type UpdateHeadingNameType = {
  db: PouchDB.Database | undefined;
  headingId: string;
  newName: string;
};

export const updateHeadingName = async ({
  db,
  headingId,
  newName,
}: UpdateHeadingNameType): Promise<void> => {
  if (!db) return;
  let doc: DBHeading;
  try {
    doc = (await db.get(headingId)) as DBHeading;
  } catch {
    return;
  }
  if (!doc || doc.type !== "heading") return;
  await db.put({
    ...doc,
    name: newName,
    updatedAt: new Date().toISOString(),
  });
};

type UpdateItemInListType = {
  property: string;
  value: any;
  id: string;
  list: any[];
};

export const updateItemInList = ({
  property,
  value,
  list,
  id,
}: UpdateItemInListType) => {
  return list.map((i) => {
    if (i._id === id) {
      return {
        ...i,
        [property]: value,
      };
    }
    return i;
  });
};

type PatchItemInListType = {
  id: string;
  list: ServiceItem[];
  patch: Partial<ServiceItem>;
};

/** Merge several ServiceItem fields at once (e.g. background + localImage). */
export const patchItemInList = ({ id, list, patch }: PatchItemInListType) =>
  list.map((i) => (i._id === id ? { ...i, ...patch } : i));

/**
 * Outline-row thumbnail fields when a slide background is applied.
 * Prefer a cloud URL when present so list `<img>` tags can load without
 * resolving `local-image://` / `local-video-file://`. Always keep local
 * metadata so owner devices can still use the local copy.
 */
export const getServiceItemListBackgroundPatch = ({
  background,
  mediaInfo,
}: {
  background: string;
  mediaInfo?: MediaType;
}): Pick<ServiceItem, "background" | "localImage" | "localVideoFile"> => {
  if (mediaInfo?.type === "video") {
    if (mediaInfo.localVideoFile) {
      return {
        background:
          mediaInfo.localVideoFile.cloudUrl || mediaInfo.placeholderImage || "",
        localImage: undefined,
        localVideoFile: mediaInfo.localVideoFile,
      };
    }
    return {
      background: mediaInfo.placeholderImage || "",
      localImage: undefined,
      localVideoFile: undefined,
    };
  }
  return {
    background: mediaInfo?.localImage?.cloudUrl || background,
    localImage: mediaInfo?.localImage,
    localVideoFile: undefined,
  };
};

type CreateNewItemList = {
  db: PouchDB.Database | undefined;
  name: string;
  currentLists: ItemList[];
  /**
   * Controller that owns this outline. Omitted / presentation keeps the
   * registry entry unscoped so legacy and overlay-controller pickers see it.
   */
  controllerScope?: string;
};

/** Registry fields for a new outline entry (detail doc stays scope-free). */
const toItemListRegistryEntry = (
  _id: string,
  name: string,
  controllerScope?: string,
): ItemList => {
  const scope = controllerScope?.trim();
  if (!scope || scope === DEFAULT_OUTLINE_SCOPE) {
    return { _id, name };
  }
  return { _id, name, controllerScope: scope };
};

export const createNewItemList = async ({
  db,
  name,
  currentLists,
  controllerScope,
}: CreateNewItemList): Promise<ItemList> => {
  const newName = makeUnique({
    value: name,
    property: "name",
    list: currentLists,
  });
  const _id = makeUnique({
    value: newName,
    property: "_id",
    list: currentLists,
  });
  const list: ItemListDetails = {
    name: newName,
    _id,
    items: [],
    overlays: [],
  };
  const registryEntry = toItemListRegistryEntry(_id, newName, controllerScope);
  if (!db) return registryEntry;
  try {
    const response: DBItemListDetails = await db.get(list._id);
    return toItemListRegistryEntry(
      response._id,
      response.name,
      controllerScope,
    );
  } catch (error) {
    const readError = error as { status?: number | string; name?: string } | null;
    if (readError?.status !== 404 && readError?.status !== "404" && readError?.name !== "not_found") {
      throw error;
    }
    await db.put({
      ...list,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    return registryEntry;
  }
};

type CreateItemListFromExisting = {
  db: PouchDB.Database | undefined;
  currentLists: ItemList[];
  list: ItemList;
  /** Scope for the copy; defaults to the source outline's scope. */
  controllerScope?: string;
};

export const createItemListFromExisting = async ({
  db,
  currentLists,
  list,
  controllerScope,
}: CreateItemListFromExisting): Promise<ItemList | null> => {
  if (!db) return null;

  try {
    const response: DBItemListDetails = await db.get(list._id);
    const name = makeUnique({
      value: list.name,
      property: "name",
      list: currentLists,
    });
    const _id = makeUnique({
      value: list._id,
      property: "_id",
      list: currentLists,
    });
    const newOverlays: string[] = [];
    for (const overlayId of response.overlays) {
      const overlay = (await db.get(`overlay-${overlayId}`)) as DBOverlay;
      const { _id, _rev, ...overlayDetails } = overlay;

      const newId = generateRandomId();
      const copiedOverlay = {
        ...overlayDetails,
        id: newId,
        _id: `overlay-${newId}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await db.put(copiedOverlay);

      newOverlays.push(newId);
    }
    const newList: ItemListDetails = {
      _id,
      name,
      items: response.items,
      overlays: newOverlays,
    };
    await db.put({
      ...newList,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    return toItemListRegistryEntry(
      newList._id,
      newList.name,
      controllerScope ?? list.controllerScope,
    );
  } catch (error) {
    console.error(error);
    return null;
  }
};

export const buildServiceTimeItem = (): DBItem => ({
  _id: SERVICE_TIME_COUNTDOWN_ID,
  name: "Upcoming Service",
  type: "service-time",
  selectedArrangement: 0,
  arrangements: [],
  slides: [
    {
      id: "service-time-slide",
      type: "Timer",
      name: "Upcoming Service",
      boxes: [
        {
          id: "service-time-bg",
          width: 100,
          height: 100,
          x: 0,
          y: 0,
          brightness: 100,
          transparent: false,
        },
        {
          id: "service-time-text",
          words: "{{service-time}}",
          width: 100,
          height: 100,
          x: 0,
          y: 0,
          topMargin: 3,
          sideMargin: 4,
          fontSize: 180,
          align: "center",
          fontColor: "rgba(255, 255, 255, 1)",
          brightness: 100,
          transparent: true,
          excludeFromOverflow: false,
          isBold: false,
          isItalic: false,
        },
      ],
    },
  ],
  shouldSendTo: { projector: false, monitor: true, stream: false },
});
