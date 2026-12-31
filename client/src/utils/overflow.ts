import {
  Arrangment,
  FormattedLyrics,
  ItemSlideType,
  ItemState,
  SlideType,
  SongOrder,
  verseType,
  BibleFontMode,
  MediaType,
  FormattedSection,
} from "../types";
import { getLetterFromIndex } from "./generalUtils";
import {
  addMonitorFormattedToSlides,
  getMonitorLayoutForSlides,
  stripMonitorBoxClones,
} from "./monitorSlideFormatter";
import { DEFAULT_FONT_PX, DEFAULT_TITLE_FONT_PX } from "../constants";
import { getMaxLines, getNumLines } from "./textMeasurement";
import { createBox, createNewSlide } from "./slideCreation";
import generateRandomId from "./generateRandomId";

const formatVerseRange = (verses: verseType[]): string => {
  if (verses.length === 0) return "";
  if (verses.length === 1) return verses[0].name;

  const numbers = verses.map((v) => parseInt(v.name));
  const ranges: string[] = [];
  let start = numbers[0];
  let prev = numbers[0];

  for (let i = 1; i <= numbers.length; i++) {
    if (i === numbers.length || numbers[i] !== prev + 1) {
      ranges.push(start === prev ? start.toString() : `${start}-${prev}`);
      if (i < numbers.length) {
        start = numbers[i];
      }
    }
    if (i < numbers.length) {
      prev = numbers[i];
    }
  }

  return ranges.join(", ");
};

export const matchesSongLyricPage = (slideName: string | undefined, name: string) =>
  slideName === name || (slideName?.startsWith(name) &&
    /^[a-z]+$/i.test(slideName.slice(name.length).replace(/\u200B/g, "")));

const findSongSectionPages = (slides: ItemSlideType[], name: string, occurrence: number) => {
  const groups: ItemSlideType[][] = [];
  for (const old of slides) {
    if (!matchesSongLyricPage(old.name, name)) continue;
    if (!groups.length || old.boxes[1]?.slideIndex === 0) groups.push([]);
    groups[groups.length - 1].push(old);
  }
  return groups[occurrence] ?? [];
};

type FormatSectionType = {
  text: string;
  type: SlideType;
  name: string;
  slides: ItemSlideType[];
  newSlides: ItemSlideType[];
  fontSizePx: number;
  selectedBox: number;
  selectedSlide: ItemSlideType;
  preserveIdentity?: boolean;
  existingPages?: ItemSlideType[];
  newPageFontSizePx?: number;
};

export const formatSection = ({
  text,
  type,
  name,
  slides,
  newSlides,
  fontSizePx,
  selectedBox,
  selectedSlide,
  preserveIdentity = false,
  existingPages,
  newPageFontSizePx,
}: FormatSectionType): ItemSlideType[] => {
  const lines = text.split("\n");
  const formattedSlides: ItemSlideType[] = [];
  let currentBoxes = [];

  let maxLines = 0,
    lineHeight = 0,
    lineCounter = 0,
    counter = 0;
  let boxWords = "";
  let slidePosition = 0;

  for (let i = 0; i < lines.length; ++i) {
    counter = 0;
    lineCounter = 0;
    boxWords = "";
    slidePosition = newSlides.length + formattedSlides.length;

    if (slides[slidePosition]) currentBoxes = slides[slidePosition].boxes;
    else currentBoxes = slides[slides.length - 1].boxes || [];

    const currentBox = currentBoxes[1];
    const pageFontSizePx = preserveIdentity
      ? (slides[slidePosition]
          ? currentBox.fontSize ?? fontSizePx
          : newPageFontSizePx ?? currentBox.fontSize ?? fontSizePx)
      : fontSizePx;

    ({ maxLines, lineHeight } = getMaxLines({
      fontSizePx: pageFontSizePx,
      height: currentBox.height,
      isBold: currentBox.isBold,
      isItalic: currentBox.isItalic,
      topMargin: currentBox.topMargin,
    }));

    while (i + counter < lines.length && lineCounter < maxLines) {
      let testWords = boxWords + lines[i + counter];

      if (i + counter < lines.length - 1) testWords += "\n";

      const lineCount = getNumLines({
        text: lines[i + counter],
        fontSizePx: pageFontSizePx,
        lineHeight,
        width: currentBox.width,
        isBold: currentBox.isBold,
        isItalic: currentBox.isItalic,
        sideMargin: currentBox.sideMargin,
      });

      // If the text can't fit and we're not on the first round of the loop
      // break the loop. Existing text will be added and the next round will grab
      // The rest of the text
      if (lineCount + lineCounter > maxLines && counter > 0) {
        break;
      }

      boxWords = testWords;
      lineCounter += lineCount;
      counter++;
    }

    const box = Object.assign({}, currentBox);
    if (boxWords === "") boxWords = " ";
    box.words = boxWords;
    box.excludeFromOverflow = false;

    i += counter - 1;
    const candidate: ItemSlideType | undefined = preserveIdentity ? (existingPages ?? slides)[formattedSlides.length] : undefined;
    const previous: ItemSlideType | undefined = candidate && matchesSongLyricPage(candidate.name, name) ? candidate : undefined;
    const generated: ItemSlideType = createNewSlide({
        type,
        name,
        boxes: currentBoxes.map((_box, index) => {
          if (index === selectedBox) {
            return box;
          } else {
            return _box;
          }
        }),
        fontSize: pageFontSizePx,
        fontColor: selectedSlide.boxes[selectedBox].fontColor,
        slideIndex: formattedSlides.length,
        background: currentBoxes[0].background || undefined,
        isBold: selectedSlide.boxes[selectedBox].isBold,
        isItalic: selectedSlide.boxes[selectedBox].isItalic,
        formattedTextDisplayInfo: preserveIdentity ? slides[slidePosition]?.formattedTextDisplayInfo : selectedSlide.formattedTextDisplayInfo,
      });
    formattedSlides.push(preserveIdentity ? {
      ...previous,
      ...generated,
      id: previous?.id ?? generated.id,
      boxes: generated.boxes.map((box, index) => ({
        ...box,
        id: previous?.boxes[index]?.id ?? generateRandomId(),
      })),
    } : generated);
  }

  return stripMonitorBoxClones(formattedSlides);
};

/**
 * Match the section/page templates used by {@link formatLyrics}. For legacy
 * unnamed templates, retain the title/prior-section positional offset.
 */
export const getNewSlidesOffsetForSectionPreview = ({
  songOrder,
  formattedLyrics,
  slides,
  targetSectionName,
  fontSizePx,
  selectedSlide,
}: {
  songOrder: SongOrder[];
  formattedLyrics: FormattedLyrics[];
  slides: ItemSlideType[];
  targetSectionName: string;
  fontSizePx: number;
  selectedSlide: ItemSlideType;
}): number => {
  const sectionIndex = songOrder.findIndex((s) => s.name === targetSectionName);
  let offset = 1;
  if (sectionIndex <= 0) {
    return offset;
  }

  const dummyNewSlides = (length: number) =>
    Array.from({ length }, () => ({} as ItemSlideType));

  const occurrences = new Map<string, number>();
  for (let j = 0; j < sectionIndex; j++) {
    const name = songOrder[j].name;
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    const sectionSlides = findSongSectionPages(slides, name, occurrence);
    const lyrics =
      formattedLyrics.find((e) => e.name === name)?.words || "";
    const type = name.split(" ")[0] as SlideType;
    const produced = formatSection({
      text: lyrics,
      type,
      name,
      slides: sectionSlides.length ? sectionSlides : slides,
      newSlides: sectionSlides.length ? [] : dummyNewSlides(offset),
      preserveIdentity: sectionSlides.length > 0,
      fontSizePx,
      selectedSlide,
      selectedBox: 1,
    });
    offset += produced.length;
  }
  return offset;
};

// Helper function to get or initialize formattedSections from slides
export const getFormattedSections = (
  slides: ItemSlideType[],
  selectedBox: number,
  existingSections: FormattedSection[] = [],
): FormattedSection[] => {
  const sectionsMap = new Map<number, { words: string; slideSpan: number }>();

  slides.forEach((slide) => {
    const sectionMatch = slide.name.match(/Section (\d+)/);
    if (sectionMatch) {
      const sectionNum = parseInt(sectionMatch[1]);
      const words = slide.boxes[selectedBox]?.words || "";

      if (!sectionsMap.has(sectionNum)) {
        sectionsMap.set(sectionNum, { words: "", slideSpan: 0 });
      }

      const section = sectionsMap.get(sectionNum)!;
      // Combine words from all slides in the section
      if (section.words) {
        const alreadyHasNewline = section.words.endsWith("\n");
        const shouldAddNewline = !alreadyHasNewline && words.trim().length > 0;
        section.words += shouldAddNewline ? "\n" + words : words;
      } else {
        section.words = words;
      }
      section.slideSpan += 1;
    }
  });

  return Array.from(sectionsMap.entries())
    .map(([sectionNum, { words, slideSpan }]) => {
      const name = existingSections.find(
        (section) => section.sectionNum === sectionNum,
      )?.name;
      return {
        sectionNum,
        ...(name ? { name } : {}),
        words,
        slideSpan,
        id: generateRandomId(),
      };
    })
    .sort((a, b) => a.sectionNum - b.sectionNum);
};

export const ensureSlidesHaveMonitorBandFormatting = (
  slides: ItemSlideType[],
  layout?: ItemState["monitorLayout"],
): ItemSlideType[] => {
  if (slides.length === 0 || !layout) return slides;

  const slidesWithBandBox = slides.filter((slide) => Boolean(slide.boxes?.[1]));
  if (slidesWithBandBox.length === 0) return slides;

  return addMonitorFormattedToSlides(slides, layout);
};

export const formatFree = (item: ItemState) => {
  const { selectedSlide, selectedBox } = item;
  const slides = item.slides;
  const slide = slides[selectedSlide];
  const newSlides: ItemSlideType[] = [];

  const fontSizePx = slide.boxes[selectedBox].fontSize ?? DEFAULT_FONT_PX;
  const fontColor = slide.boxes[selectedBox].fontColor || "rgb(255, 255, 255)";
  const isBold = slide.boxes[selectedBox].isBold || false;
  const isItalic = slide.boxes[selectedBox].isItalic || false;
  const formattedTextDisplayInfo = slide.formattedTextDisplayInfo;
  const minFontSizePx = 2;

  // Get the current section number from the slide name
  const currentSectionMatch = slide.name.match(/Section (\d+)/);
  const currentSectionNum = currentSectionMatch
    ? parseInt(currentSectionMatch[1])
    : 1;

  // Get formattedSections - should always exist after migration
  const formattedSections =
    item.formattedSections ||
    getFormattedSections(slides, selectedBox, item.formattedSections || []);
  const currentSection = formattedSections.find(
    (s) => s.sectionNum === currentSectionNum,
  );

  if (!currentSection) {
    console.error(
      `Section ${currentSectionNum} not found in formattedSections`,
    );
    return {
      ...item,
      slides: stripMonitorBoxClones(item.slides),
      monitorLayout: getMonitorLayoutForSlides(item.slides),
    };
  }

  const sectionWords = currentSection.words;

  // Get the background from the last slide in the section
  const currentSectionSlides = slides.filter((slide) =>
    slide.name.includes(`Section ${currentSectionNum}`),
  );
  const lastSlideInSection =
    currentSectionSlides[currentSectionSlides.length - 1];
  const background = lastSlideInSection?.boxes[0]?.background || undefined;

  let _formattedSlides: ItemSlideType[] = [];
  if (slide.overflow === "fit") {
    let currentFontSizePx = fontSizePx;
    let maxLines = 0;
    let lineHeight = 0;
    let numLines = 0;

    while (currentFontSizePx >= minFontSizePx) {
      ({ maxLines, lineHeight } = getMaxLines({
        fontSizePx: currentFontSizePx,
        height: slide.boxes[selectedBox].height,
        isBold,
        isItalic,
      }));

      numLines = getNumLines({
        text: sectionWords,
        fontSizePx: currentFontSizePx,
        lineHeight,
        width: slide.boxes[selectedBox].width,
        isBold,
        isItalic,
      });

      if (numLines <= maxLines) {
        break;
      }
      currentFontSizePx -= 1;
    }

    if (currentFontSizePx < minFontSizePx) {
      _formattedSlides = formatSection({
        text: sectionWords,
        type: slide.type,
        name: slide.name,
        slides: currentSectionSlides,
        newSlides,
        fontSizePx: minFontSizePx,
        selectedSlide: slide,
        selectedBox,
      });
    } else {
      _formattedSlides = [
        createNewSlide({
          type: slide.type,
          name: `Section ${currentSectionNum}`,
          boxes: slide.boxes.map((box, index) => {
            if (index === selectedBox) {
              return {
                ...box,
                fontSize: currentFontSizePx,
                words: sectionWords,
              };
            }
            return box;
          }),
          fontSize: currentFontSizePx,
          fontColor,
          slideIndex: 0,
          overflow: "fit",
          background,
          isBold,
          isItalic,
          formattedTextDisplayInfo,
        }),
      ];
    }
  } else {
    _formattedSlides = formatSection({
      text: sectionWords,
      type: slide.type,
      name: slide.name,
      slides: currentSectionSlides,
      newSlides,
      fontSizePx,
      selectedSlide: slide,
      selectedBox,
    });
  }

  const formattedSlides = _formattedSlides.map((newSlide, index) => {
    // Update slide names with section numbers and letters
    const id = newSlide.id ?? generateRandomId();

    // Get the corresponding current section slide if it exists
    const currentSectionSlide = currentSectionSlides[index];

    // Combine boxes from both slides, prioritizing the selected box from formatted slides
    const combinedBoxes = newSlide.boxes.map((box, boxIndex) => {
      if (boxIndex === selectedBox) {
        // Keep the box from formatted slides for the selected box
        return box;
      } else if (currentSectionSlide?.boxes?.[boxIndex]) {
        // Use box from current section slide for other indices
        return currentSectionSlide.boxes[boxIndex];
      }
      // Fallback to formatted slide box if no current section box exists
      return box;
    });

    // Keep live-input (and other) media sources across overflow rebuilds.
    const preservedMediaSource =
      currentSectionSlide?.mediaSource ?? newSlide.mediaSource;

    // Create the new slide with the background from the last slide
    const newSlideWithBackground = {
      ...newSlide,
      name:
        _formattedSlides.length > 1
          ? `Section ${currentSectionNum}${getLetterFromIndex(index, true)}`
          : `Section ${currentSectionNum}`,
      id,
      overflow: slide.overflow,
      boxes: combinedBoxes,
      background,
      ...(preservedMediaSource ? { mediaSource: preservedMediaSource } : {}),
    };

    return newSlideWithBackground;
  });

  // Remove all slides from current section and save location
  const firstSlideLocation = slides.findIndex((slide) =>
    slide.name.includes(`Section ${currentSectionNum}`),
  );
  const updatedSlides = slides.filter(
    (slide) => !slide.name.includes(`Section ${currentSectionNum}`),
  );

  // Replace all slides of section with updated slides
  updatedSlides.splice(firstSlideLocation, 0, ...formattedSlides);

  // Update formattedSections with the new section data
  const updatedFormattedSections = formattedSections.map((section) => {
    if (section.sectionNum === currentSectionNum) {
      return {
        ...section,
        words: sectionWords,
        slideSpan: formattedSlides.length,
      };
    }
    return section;
  });

  return {
    ...item,
    slides: stripMonitorBoxClones(updatedSlides),
    monitorLayout: getMonitorLayoutForSlides(updatedSlides),
    formattedSections: updatedFormattedSections,
  };
};

export type SongFormattingOptions = {
  /** Font size requested by an explicit font-size edit for pages created by reflow. */
  newPageFontSizePx?: number;
  /** Limits a selected-slide font-size edit to its section occurrence. */
  newPageFontSizeFor?: { sectionName: string; occurrence: number };
};

export const formatLyrics = (
  item: ItemState,
  { newPageFontSizePx, newPageFontSizeFor }: SongFormattingOptions = {},
) => {
  const selectedArrangement = item.selectedArrangement || 0;
  const selectedSlide = item.selectedSlide || 1;
  const arrangements = item.arrangements || [];
  const selectedArrangementSlides = arrangements[selectedArrangement].slides || [];
  const hasUsableSlideTemplates = (slides: ItemSlideType[]) =>
    slides.length > 0 && slides.every((candidate) => candidate.boxes?.length > 1);
  const inheritedSlideTemplates = arrangements.find((arrangement, index) =>
    index !== selectedArrangement && hasUsableSlideTemplates(arrangement.slides || []),
  )?.slides;
  const createDefaultTemplateSlide = (type: SlideType, name: string, words: string) => {
    const boxes = [
      createBox({ words: "", width: 100, height: 100 }),
      createBox({
        words,
        width: 100,
        height: 100,
        fontSize: DEFAULT_FONT_PX,
        fontColor: "rgba(255, 255, 255, 1)",
        transparent: true,
        topMargin: 3,
        sideMargin: 4,
      }),
    ];
    return createNewSlide({ type, name, boxes, words: ["", words] });
  };
  // New arrangements have no slide layout yet. Reuse this song's existing
  // layout as a template, or make a standard title/body/blank set for a new
  // song whose arrangements have not been presented before.
  const slides = hasUsableSlideTemplates(selectedArrangementSlides)
    ? selectedArrangementSlides
    : inheritedSlideTemplates || [
      createDefaultTemplateSlide("Title", "Title", item.name || " "),
      createDefaultTemplateSlide("Verse", "Verse 1", " "),
      createDefaultTemplateSlide("Blank", "Blank", " "),
    ];
  const slide = slides[selectedSlide] ?? slides[1] ?? slides[0];

  const boxes = slides[0].boxes;
  const lastSlide = slides.length - 1;
  const lastBoxes = slides[lastSlide].boxes;

  const newSlides = [slides[0]?.type === "Title" || slides[0]?.name === "Title" ? slides[0] :
    createNewSlide({
      type: "Title",
      name: "Title",
      boxes,
      words: ["", boxes[1].words || " "],
      fontSize: boxes[1].fontSize ?? DEFAULT_FONT_PX,
      fontColor: boxes[1].fontColor || "rgb(255, 255, 255)",
    }),
  ];
  const songOrder = arrangements[selectedArrangement].songOrder;
  const formattedLyrics = arrangements[selectedArrangement].formattedLyrics;
  const fontSizePx = slide
    ? (slide.boxes[1].fontSize ?? DEFAULT_FONT_PX)
    : DEFAULT_FONT_PX;

  // Match section occurrences and page ordinals, never global array positions:
  // overflow in Verse 1 must not borrow Chorus identities or box layouts.
  const occurrences = new Map<string, number>();
  for (let i = 0; i < songOrder.length; ++i) {
    const name = songOrder[i].name;
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    const sectionSlides = findSongSectionPages(slides, name, occurrence);
    const lyrics =
      formattedLyrics.find((e) => e.name === songOrder[i].name)?.words || "";

    newSlides.push(
      ...formatSection({
        text: lyrics,
        type: songOrder[i].name.split(" ")[0] as SlideType,
        name: songOrder[i].name,
        slides: sectionSlides.length ? sectionSlides : [slide ?? slides[1] ?? slides[0]],
        newSlides: [],
        fontSizePx,
        selectedSlide: slide,
        selectedBox: 1,
        preserveIdentity: true,
        existingPages: sectionSlides,
        newPageFontSizePx:
          !newPageFontSizeFor ||
          (newPageFontSizeFor.sectionName === name &&
            newPageFontSizeFor.occurrence === occurrence)
            ? newPageFontSizePx
            : undefined,
      }),
    );
  }

  newSlides.push(slides[lastSlide]?.type === "Blank" || slides[lastSlide]?.name === "Blank" ? slides[lastSlide] : createNewSlide({ type: "Blank", boxes: lastBoxes }));
  return stripMonitorBoxClones(newSlides);
};

export const formatSong = (
  _item: ItemState,
  options: SongFormattingOptions = {},
) => {
  const item = {
    ..._item,
    arrangements: _item.arrangements
      ? _item.arrangements.map((el, i): Arrangment => {
          const slides =
            i === _item.selectedArrangement
              ? formatLyrics(_item, options)
              : stripMonitorBoxClones(el.slides ?? []);
          const monitorLayout =
            i === _item.selectedArrangement || !el.monitorLayout
              ? getMonitorLayoutForSlides(slides)
              : el.monitorLayout;
          return { ...el, slides, monitorLayout };
        })
      : [],
  };

  const selectedArrangement = item.selectedArrangement || 0;

  const slides = item.arrangements[selectedArrangement].slides;

  const songOrder = item.arrangements[selectedArrangement].songOrder;

  const formattedLyrics = item.arrangements[
    selectedArrangement
  ].formattedLyrics.map((ele) => {
    const type = ele.name;
    let counter = 0;
    let songOrderCounter = 0;
    let slideSpan = 0;

    for (let j = 0; j < songOrder.length; j++) {
      if (type === songOrder[j].name) ++songOrderCounter;
    }
    for (let j = 0; j < slides.length; j++) {
      if (type === slides[j].name) ++counter;
    }
    if (songOrderCounter !== 0) {
      slideSpan = counter / songOrderCounter;
    } else slideSpan = counter;
    return { ...ele, slideSpan };
  });

  // Create a map to track how many times we've seen each section
  const sectionOccurrences = new Map<string, number>();

  const updatedSlides = slides.map((slide, index) => {
    const formattedLyric = formattedLyrics.find((e) => e.name === slide.name);
    if (!formattedLyric || formattedLyric.slideSpan < 2) return slide;

    // Get how many times we've seen this section
    const occurrence = sectionOccurrences.get(slide.name) || 0;
    sectionOccurrences.set(slide.name, occurrence + 1);

    // Calculate which letter to use based on the occurrence and slideSpan
    const letterIndex = occurrence % Math.ceil(formattedLyric.slideSpan);

    return {
      ...slide,
      name: `${slide.name}${getLetterFromIndex(letterIndex, true)}`,
    };
  });

  item.arrangements[selectedArrangement] = {
    ...item.arrangements[selectedArrangement],
    formattedLyrics,
    slides: updatedSlides,
  };

  return { ...item, slides: [], arrangements: item.arrangements.map((arrangement, index) =>
    index === selectedArrangement ? { ...arrangement, slides: updatedSlides } : arrangement,
  ) };
};

type formatBibleType = {
  item: ItemState;
  mode: BibleFontMode;
  verses?: verseType[];
  book?: string;
  chapter?: string;
  version?: string;
  background?: string;
  mediaInfo?: MediaType;
  brightness?: number;
  isNew?: boolean;
};
export const formatBible = ({
  item,
  mode,
  verses,
  book,
  chapter,
  version,
  background,
  mediaInfo,
  brightness,
  isNew,
}: formatBibleType): ItemState => {
  const slides = item.slides.length
    ? item.slides
    : [
        createNewSlide({
          type: "Title",
          itemType: "bible",
          fontSize: DEFAULT_TITLE_FONT_PX,
          words: ["", item.name],
          background,
          mediaInfo,
          brightness,
        }),

        createNewSlide({
          itemType: "bible",
          type: "Verse",
          fontSize: DEFAULT_FONT_PX,
          background,
          mediaInfo,
          brightness,
          boxes: [
            createBox({}),
            createBox({
              height: 92,
            }),
            createBox({ height: 8 }),
          ],
          words: ["", "", ""],
        }),
      ];
  const boxes = slides[0]?.boxes || [];

  const newSlides = [
    createNewSlide({
      type: "Title",
      itemType: "bible",
      fontSize: boxes[1]?.fontSize ?? DEFAULT_FONT_PX,
      words: ["", boxes[1]?.words || " "],
      background: boxes[0]?.background || background,
      mediaInfo: boxes[0]?.mediaInfo || mediaInfo,
      brightness: boxes[0]?.brightness || brightness,
      isBold: boxes[1]?.isBold || false,
      isItalic: boxes[1]?.isItalic || false,
    }),
  ];
  const _item = {
    ...item,
    background: item.background || background,
    slides: [...slides],
  };

  const _book = book || item.bibleInfo?.book || "";
  const _chapter = chapter || item.bibleInfo?.chapter || "";
  const _version = version || item.bibleInfo?.version || "";
  const _verses = verses || item.bibleInfo?.verses || [];

  if (_verses.length)
    newSlides.push(
      ...formatBibleVerses({
        verses: _verses,
        item: _item,
        mode,
        book: _book,
        chapter: _chapter,
        version: _version,
        isNew,
      }),
    );
  else
    newSlides.push(
      ...formatBibleVerses({
        verses: [],
        item: _item,
        mode,
        book: _book,
        chapter: _chapter,
        version: _version,
        isNew,
      }),
    );

  _item.slides = stripMonitorBoxClones(newSlides);
  _item.monitorLayout = getMonitorLayoutForSlides(newSlides);

  return {
    ..._item,
    bibleInfo: {
      book: _book,
      chapter: _chapter,
      version: _version,
      verses: _verses,
      fontMode: mode,
    },
  };
};

type GetBibleNameType = {
  book: string | undefined;
  chapter: string | undefined;
  verse: string | undefined;
  version: string | undefined;
};
const getBibleName = ({ book, chapter, verse, version }: GetBibleNameType) =>
  `${book} ${chapter}:${verse} ${version?.toUpperCase()}`;

type formatBibleVersesType = {
  verses?: verseType[];
  item: ItemState;
  mode: BibleFontMode;
  isNew?: boolean;
  book?: string;
  chapter?: string;
  version?: string;
};
const formatBibleVerses = ({
  verses,
  item,
  mode,
  book,
  chapter,
  version,
  isNew,
}: formatBibleVersesType) => {
  const slides = item.slides || [];
  const referenceIndex = item.selectedSlide > 0 ? item.selectedSlide : 1;
  const currentSlide: ItemSlideType = slides[referenceIndex] || {};
  const titleSlideText = slides[0]?.boxes[1]?.words?.trim() || "";

  const currentBoxes = [...currentSlide.boxes];
  const box1FontPx = currentBoxes[1].fontSize ?? DEFAULT_FONT_PX;
  let { maxLines, lineHeight } = getMaxLines({
    fontSizePx: box1FontPx,
    height: currentBoxes[1].height || 95,
    isBold: currentBoxes[1].isBold,
    isItalic: currentBoxes[1].isItalic,
  });
  const formattedVerses = [];

  if (mode === "separate" && verses) {
    for (let i = 0; i < verses.length; ++i) {
      const verse = verses[i];
      const words = verse.text?.split(" ") || [];
      let slide = "";
      const verseSplitCounts: { [key: string]: number } = {};
      let needsLetters = false;

      let tempSlide = "";
      for (let j = 0; j < words.length; j++) {
        const testSlide = tempSlide + (tempSlide ? " " : "") + words[j];
        const versePrefix = "\u200B" + verse.name + ".\u200B ";
        const fullText = versePrefix + testSlide;

        if (
          getNumLines({
            text: fullText,
            fontSizePx: box1FontPx,
            lineHeight,
            width: currentBoxes[1].width,
            isBold: currentBoxes[1].isBold,
            isItalic: currentBoxes[1].isItalic,
          }) <= maxLines
        ) {
          tempSlide = testSlide;
        } else {
          needsLetters = true;
          break;
        }
      }

      // Reset for actual processing
      tempSlide = "";
      for (let j = 0; j < words.length; j++) {
        const testSlide = slide + (slide ? " " : "") + words[j];
        const versePrefix =
          "\u200B" +
          verse.name +
          (needsLetters
            ? getLetterFromIndex(verseSplitCounts[verse.name] || 0)
            : "") +
          ".\u200B ";
        const fullText = versePrefix + testSlide;

        if (
          getNumLines({
            text: fullText,
            fontSizePx: box1FontPx,
            lineHeight,
            width: currentBoxes[1].width,
            isBold: currentBoxes[1].isBold,
            isItalic: currentBoxes[1].isItalic,
          }) <= maxLines
        ) {
          slide = testSlide;
        } else {
          // Create slide with current words
          if (slide) {
            if (!verseSplitCounts[verse.name]) {
              verseSplitCounts[verse.name] = 0;
            }
            const currentPrefix =
              "\u200B" +
              verse.name +
              (needsLetters
                ? getLetterFromIndex(verseSplitCounts[verse.name])
                : "") +
              ".\u200B ";
            const cleanText = slide.replace(/^\u200B\d+\.\u200B\s*/, "");

            formattedVerses.push(
              createNewSlide({
                type: "Verse",
                name:
                  "Verse " +
                  verse.name +
                  (needsLetters
                    ? getLetterFromIndex(verseSplitCounts[verse.name], true)
                    : ""),
                itemType: "bible",
                boxes: isNew
                  ? [currentBoxes[0], { ...currentBoxes[1] }]
                  : [currentBoxes[0], { ...currentBoxes[1] }, currentBoxes[2]],
                words: [
                  "",
                  currentPrefix + cleanText,
                  titleSlideText ||
                    getBibleName({
                      book,
                      chapter,
                      verse:
                        verse.name +
                        (needsLetters
                          ? getLetterFromIndex(verseSplitCounts[verse.name])
                          : ""),
                      version,
                    }),
                ],
              }),
            );
            verseSplitCounts[verse.name]++;
          }
          // Start new slide with current word
          slide = words[j];
        }
      }

      // Add remaining text if any
      if (slide) {
        if (!verseSplitCounts[verse.name]) {
          verseSplitCounts[verse.name] = 0;
        }
        const currentPrefix =
          "\u200B" +
          verse.name +
          (needsLetters
            ? getLetterFromIndex(verseSplitCounts[verse.name])
            : "") +
          ".\u200B ";
        const cleanText = slide.replace(/^\u200B\d+\.\u200B\s*/, "");

        formattedVerses.push(
          createNewSlide({
            itemType: "bible",
            type: "Verse",
            name:
              "Verse " +
              verse.name +
              (needsLetters
                ? getLetterFromIndex(verseSplitCounts[verse.name], true)
                : ""),
            boxes: isNew
              ? [currentBoxes[0], { ...currentBoxes[1] }]
              : [currentBoxes[0], { ...currentBoxes[1] }, currentBoxes[2]],
            words: [
              "",
              currentPrefix + cleanText,
              titleSlideText ||
                getBibleName({
                  book,
                  chapter,
                  verse:
                    verse.name +
                    (needsLetters
                      ? getLetterFromIndex(verseSplitCounts[verse.name])
                      : ""),
                  version,
                }),
            ],
          }),
        );
        verseSplitCounts[verse.name]++;
      }
    }
  }

  if (mode === "fit" && verses) {
    for (let i = 0; i < verses.length; ++i) {
      const verse = verses[i];
      const words = verse.text?.split(" ") || [];
      let slide = "";
      let currentFontSizePx = currentBoxes[1]?.fontSize ?? DEFAULT_FONT_PX;
      let fitProcessing = true;
      const versePrefix = "\u200B" + verse.name + ".\u200B ";

      ({ maxLines, lineHeight } = getMaxLines({
        fontSizePx: currentFontSizePx,
        height: currentBoxes[1].height || 95,
        isBold: currentBoxes[1].isBold,
        isItalic: currentBoxes[1].isItalic,
      }));

      while (fitProcessing) {
        let tempSlide = "";
        for (let j = 0; j < words.length; j++) {
          const update = tempSlide + words[j];
          if (
            getNumLines({
              text: versePrefix + update,
              fontSizePx: currentFontSizePx,
              lineHeight,
              width: currentBoxes[1].width,
              isBold: currentBoxes[1].isBold,
              isItalic: currentBoxes[1].isItalic,
            }) <= maxLines
          )
            tempSlide = update + " ";
          else {
            currentFontSizePx -= 1;
            ({ maxLines, lineHeight } = getMaxLines({
              fontSizePx: currentFontSizePx,
              height: currentBoxes[1].height || 95,
              isBold: currentBoxes[1].isBold,
              isItalic: currentBoxes[1].isItalic,
            }));
            tempSlide = "";
            break;
          }
        }
        if (tempSlide) {
          slide = tempSlide;
          fitProcessing = false;
        }
      }

      formattedVerses.push(
        createNewSlide({
          itemType: "bible",
          type: "Verse",
          name: "Verse " + verse.name,
          boxes: isNew
            ? [
                currentBoxes[0],
                { ...currentBoxes[1], fontSize: currentFontSizePx },
              ]
            : [
                currentBoxes[0],
                { ...currentBoxes[1], fontSize: currentFontSizePx },
                currentBoxes[2],
              ],
          words: [
            "",
            versePrefix + slide,
            titleSlideText ||
              getBibleName({ book, chapter, verse: verse.name, version }),
          ],
        }),
      );
    }
  }

  if (mode === "multiple" && verses) {
    let currentSlide = "";
    let currentVerses: verseType[] = [];
    let currentFontSizePx = currentBoxes[1]?.fontSize ?? DEFAULT_FONT_PX;
    let previousVerse: verseType | null = null;
    const verseSplitCounts: { [key: string]: number } = {}; // Track splits per verse

    for (let i = 0; i < verses.length; ++i) {
      const verse = verses[i];
      if (!verse?.text) continue; // Skip verses without text

      const verseText = "\u200B" + verse.name + ".\u200B " + verse.text;

      // First check if this verse can fit on its own
      let singleVerseLines = getNumLines({
        text: verseText,
        fontSizePx: currentFontSizePx,
        lineHeight,
        width: currentBoxes[1]?.width || 95,
        isBold: currentBoxes[1].isBold,
        isItalic: currentBoxes[1].isItalic,
      });

      if (singleVerseLines > maxLines) {
        const verseTextWithLetter =
          "\u200B" + verse.name + "a.\u200B " + verse.text;
        singleVerseLines = getNumLines({
          text: verseTextWithLetter,
          fontSizePx: currentFontSizePx,
          lineHeight,
          width: currentBoxes[1]?.width || 95,
          isBold: currentBoxes[1].isBold,
          isItalic: currentBoxes[1].isItalic,
        });
      }

      const combinedText = currentSlide
        ? currentSlide + " " + verseText
        : verseText;
      let combinedLines = getNumLines({
        text: combinedText,
        fontSizePx: currentFontSizePx,
        lineHeight,
        width: currentBoxes[1]?.width || 95,
        isBold: currentBoxes[1].isBold,
        isItalic: currentBoxes[1].isItalic,
      });

      if (combinedLines > maxLines) {
        const verseTextWithLetter =
          "\u200B" + verse.name + "a.\u200B " + verse.text;
        const combinedTextWithLetter = currentSlide
          ? currentSlide + " " + verseTextWithLetter
          : verseTextWithLetter;
        combinedLines = getNumLines({
          text: combinedTextWithLetter,
          fontSizePx: currentFontSizePx,
          lineHeight,
          width: currentBoxes[1]?.width || 95,
          isBold: currentBoxes[1].isBold,
          isItalic: currentBoxes[1].isItalic,
        });
      }

      let canCombineWithPrevious = false;
      if (previousVerse && !currentSlide) {
        const previousText =
          "\u200B" + previousVerse.name + ".\u200B " + previousVerse.text;
        const combinedWithPrevious = previousText + " " + verseText;
        const combinedWithPreviousLines = getNumLines({
          text: combinedWithPrevious,
          fontSizePx: currentFontSizePx,
          lineHeight,
          width: currentBoxes[1]?.width || 95,
          isBold: currentBoxes[1].isBold,
          isItalic: currentBoxes[1].isItalic,
        });
        canCombineWithPrevious = combinedWithPreviousLines <= maxLines;

        if (!canCombineWithPrevious) {
          const verseTextWithLetter =
            "\u200B" + verse.name + "a.\u200B " + verse.text;
          const combinedWithPreviousWithLetter =
            previousText + " " + verseTextWithLetter;
          const combinedWithPreviousWithLetterLines = getNumLines({
            text: combinedWithPreviousWithLetter,
            fontSizePx: currentFontSizePx,
            lineHeight,
            width: currentBoxes[1]?.width || 95,
            isBold: currentBoxes[1].isBold,
            isItalic: currentBoxes[1].isItalic,
          });
          canCombineWithPrevious =
            combinedWithPreviousWithLetterLines <= maxLines;
        }
      }

      if (combinedLines <= maxLines) {
        // Verse fits with current slide, add it
        currentSlide = combinedText;
        currentVerses.push(verse);
        previousVerse = null;
      } else if (canCombineWithPrevious) {
        // Can combine with previous verse
        const previousText =
          "\u200B" + previousVerse!.name + ".\u200B " + previousVerse!.text;
        currentSlide = previousText + " " + verseText;
        currentVerses = [previousVerse!, verse];
        previousVerse = null;
      } else {
        // If we have a current slide, create it first
        if (currentSlide) {
          formattedVerses.push(
            createNewSlide({
              itemType: "bible",
              type: "Verse",
              name:
                (currentVerses.length > 1 ? "Verses " : "Verse ") +
                formatVerseRange(currentVerses),
              boxes: isNew
                ? [
                    currentBoxes[0],
                    { ...currentBoxes[1], fontSize: currentFontSizePx },
                  ]
                : [
                    currentBoxes[0],
                    { ...currentBoxes[1], fontSize: currentFontSizePx },
                    currentBoxes[2],
                  ],
              words: [
                "",
                currentSlide,
                titleSlideText ||
                  getBibleName({
                    book,
                    chapter,
                    verse: formatVerseRange(currentVerses),
                    version,
                  }),
              ],
            }),
          );
        }

        // If this verse can fit on its own, start a new slide with it
        if (singleVerseLines <= maxLines) {
          currentSlide = verseText;
          currentVerses = [verse];
          previousVerse = null;
        } else {
          // Handle the verse that didn't fit
          const words = verseText.split(" ");
          let tempSlide = "";
          const remainingWords = [...words];

          while (remainingWords.length > 0) {
            const word = remainingWords[0];
            const testText = tempSlide ? tempSlide + " " + word : word;
            const versePrefix =
              "\u200B" +
              verse.name +
              getLetterFromIndex(verseSplitCounts[verse.name] || 0) +
              ".\u200B ";
            const fullText = versePrefix + testText;

            if (
              getNumLines({
                text: fullText,
                fontSizePx: currentFontSizePx,
                lineHeight,
                width: currentBoxes[1]?.width || 95,
                isBold: currentBoxes[1].isBold,
                isItalic: currentBoxes[1].isItalic,
              }) <= maxLines
            ) {
              tempSlide = testText;
              remainingWords.shift();
            } else {
              if (tempSlide) {
                // Initialize split count for this verse if not exists
                if (!verseSplitCounts[verse.name]) {
                  verseSplitCounts[verse.name] = 0;
                }

                const versePrefix =
                  "\u200B" +
                  verse.name +
                  getLetterFromIndex(verseSplitCounts[verse.name]) +
                  ".\u200B ";
                // Remove the existing verse number from the text
                const cleanText = tempSlide.replace(
                  /^\u200B\d+\.\u200B\s*/,
                  "",
                );

                formattedVerses.push(
                  createNewSlide({
                    itemType: "bible",
                    type: "Verse",
                    name:
                      "Verse " +
                      verse.name +
                      getLetterFromIndex(verseSplitCounts[verse.name], true),
                    boxes: isNew
                      ? [
                          currentBoxes[0],
                          { ...currentBoxes[1], fontSize: currentFontSizePx },
                        ]
                      : [
                          currentBoxes[0],
                          { ...currentBoxes[1], fontSize: currentFontSizePx },
                          currentBoxes[2],
                        ],
                    words: [
                      "",
                      versePrefix + cleanText,
                      titleSlideText ||
                        getBibleName({
                          book,
                          chapter,
                          verse:
                            verse.name +
                            getLetterFromIndex(verseSplitCounts[verse.name]),
                          version,
                        }),
                    ],
                  }),
                );
                verseSplitCounts[verse.name]++; // Increment split count for this verse
                tempSlide = "";
              } else {
                currentFontSizePx -= 1;
                ({ maxLines, lineHeight } = getMaxLines({
                  fontSizePx: currentFontSizePx,
                  height: currentBoxes[1].height || 95,
                  isBold: currentBoxes[1].isBold,
                  isItalic: currentBoxes[1].isItalic,
                }));
              }
            }
          }

          if (tempSlide) {
            // Initialize split count for this verse if not exists
            if (!verseSplitCounts[verse.name]) {
              verseSplitCounts[verse.name] = 0;
            }

            const versePrefix =
              "\u200B" +
              verse.name +
              getLetterFromIndex(verseSplitCounts[verse.name]) +
              ".\u200B ";
            // Remove the existing verse number from the text
            const cleanText = tempSlide.replace(/^\u200B\d+\.\u200B\s*/, "");

            formattedVerses.push(
              createNewSlide({
                itemType: "bible",
                type: "Verse",
                name:
                  "Verse " +
                  verse.name +
                  getLetterFromIndex(verseSplitCounts[verse.name], true),
                boxes: isNew
                  ? [
                      currentBoxes[0],
                      { ...currentBoxes[1], fontSize: currentFontSizePx },
                    ]
                  : [
                      currentBoxes[0],
                      { ...currentBoxes[1], fontSize: currentFontSizePx },
                      currentBoxes[2],
                    ],
                words: [
                  "",
                  versePrefix + cleanText,
                  titleSlideText ||
                    getBibleName({
                      book,
                      chapter,
                      verse:
                        verse.name +
                        getLetterFromIndex(verseSplitCounts[verse.name]),
                      version,
                    }),
                ],
              }),
            );
            verseSplitCounts[verse.name]++; // Increment split count for this verse
          }

          // Reset for next verse
          currentSlide = "";
          currentVerses = [];
          previousVerse = verse;
        }
      }
    }

    // Add the last slide if there are remaining verses
    if (currentSlide && currentVerses.length > 0) {
      formattedVerses.push(
        createNewSlide({
          itemType: "bible",
          type: "Verse",
          name:
            (currentVerses.length > 1 ? "Verses " : "Verse ") +
            formatVerseRange(currentVerses),
          boxes: isNew
            ? [
                currentBoxes[0],
                { ...currentBoxes[1], fontSize: currentFontSizePx },
              ]
            : [
                currentBoxes[0],
                { ...currentBoxes[1], fontSize: currentFontSizePx },
                currentBoxes[2],
              ],
          words: [
            "",
            currentSlide,
            titleSlideText ||
              getBibleName({
                book,
                chapter,
                verse: formatVerseRange(currentVerses),
                version,
              }),
          ],
        }),
      );
    }
  }

  formattedVerses.push(
    createNewSlide({
      type: "Blank",
      boxes: currentBoxes,
      words: ["", " "],
    }),
  );

  return formattedVerses;
};
