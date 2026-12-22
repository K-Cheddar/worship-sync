import type { ServiceOutline } from "./types/importedPlan";

export type Option = {
  label: import("react").ReactNode;
  value: string;
  /** Plain text for rich option typeahead and accessibility. */
  textValue?: string;
  disabled?: boolean;
  /** Optional Tailwind classes for styling this option's label (e.g. text color). */
  className?: string;
  /** Optional heading this option sits under. Consecutive options sharing a
   * group render as one labelled section; leave unset for a flat list. */
  group?: string;
};

export type ServiceItem = {
  name: string;
  _id: string;
  background?: string;
  localImage?: LocalImageAssetReference;
  localVideoFile?: LocalVideoFileReference;
  listId: string;
  type:
    | "song"
    | "video"
    | "image"
    | "bible"
    | "timer"
    | "service-time"
    | "announcement"
    | "free"
    | "heading"
    | string;
};

export type LibraryUsageContext =
  | "standalone-song-library"
  | "controller-item-library"
  | "selection";

export type MenuSubItemType = {
  text: string;
  onClick?: () => void;
  disabled?: boolean;
  /** Pointer/keyboard focus handlers, e.g. to flash a display "identify" glow on hover. */
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
};

export type MenuItemType = {
  separator?: boolean;
  text?: string;
  onClick?: () => void;
  to?: string;
  element?: React.ReactNode;
  className?: string;
  padding?: string;
  preventClose?: boolean;
  /** Submenu items (e.g. display list). Renders as DropdownMenuSub when present. */
  subItems?: MenuSubItemType[];
  variant?: "default" | "destructive";
  disabled?: boolean;
  "aria-expanded"?: React.AriaAttributes["aria-expanded"];
};

/** Presentation text stays plain structured data so its formatting model can
 * grow independently from Service Plan rich text. */
export type SlideTextSpan = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fontSizePx?: number;
};

export type SlideTextBlock = {
  spans: SlideTextSpan[];
  align?: "left" | "center" | "right";
};

export type SlideTextDocument = {
  blocks: SlideTextBlock[];
};

export type Box = {
  words?: string;
  /** Optional structured equivalent; `words` remains the compatibility field. */
  textDocument?: SlideTextDocument;
  id?: string;
  background?: string;
  mediaInfo?: MediaType;
  width: number;
  height: number;
  label?: string;
  fontSize?: number;
  align?: "left" | "right" | "center";
  isBold?: boolean;
  isItalic?: boolean;
  brightness?: number;
  x?: number;
  y?: number;
  fontColor?: string;
  shouldKeepAspectRatio?: boolean;
  excludeFromOverflow?: boolean;
  transparent?: boolean;
  topMargin?: number;
  sideMargin?: number;
  slideIndex?: number;
  /** Monitor band only: max font size in px from formatter; view uses this when set. */
  monitorFontSizePx?: number;
};

export type SlideType =
  | "Title"
  | "Reprise"
  | "Interlude"
  | "Verse"
  | "Chorus"
  | "Refrain"
  | "Bridge"
  | "Outro"
  | "Ending"
  | "Intro"
  | "Pre-Chorus"
  | "Pre-Bridge"
  | "Blank"
  | "Section"
  | "Timer"
  | "Announcement"
  | "Media";

export type OverflowMode = "fit" | "separate";

export type MonitorLayout = {
  currentFontSizePx: number;
  nextFontSizePx: number;
};

export type ItemSlideType = {
  type: SlideType;
  name: string;
  id: string;
  boxes: Box[];
  mediaSource?: SlideMediaSource;
  videoBackgroundSendMode?: VideoBackgroundSendMode;
  /** Missing values resolve from the owning item type. */
  videoBackgroundLoop?: boolean;
  /** Legacy persisted monitor boxes. Hydration converts these to compact layout values. */
  /** Pre-calculated boxes for monitor "current" band (50% height). Set when slide is formatted. */
  monitorCurrentBandBoxes?: Box[];
  monitorNextBandBoxes?: Box[];
  overflow?: OverflowMode;
  formattedTextDisplayInfo?: FormattedTextDisplayInfo;
};

export type LinkType = "media" | "slide" | "overlay";

export type QuickLinkType = {
  label: string;
  presentationInfo?: Presentation;
  id: string;
  action?: "clear";
  displayType?: DisplayType;
  /** Named display this link belongs to; unset means the built-in for its type. */
  outputId?: string;
  linkType?: LinkType;
  canDelete: boolean;
};

/** Document kind discriminator for DB docs. Used to distinguish doc types without _id/type checks. */
export type DocType =
  | "item"
  | "heading"
  | "itemLists"
  | "itemListDetails"
  | "allItems"
  | "overlay"
  | "overlayTemplates"
  | "preferences"
  | "quickLinks"
  | "monitorSettings"
  | "mediaRouteFolders"
  | "credits"
  | "credit"
  | "credit-history"
  | "overlay-history"
  | "song-v2-root"
  | "song-v2-arrangement"
  | "song-v2-slide"
  | "board-alias"
  | "board"
  | "board-post"
  | "services"
  | "media"
  | "mediaItem"
  | "mediaFolders"
  | "mediaLibraryMeta"
  | "unknown";

export type DBItem = ItemProperties & {
  _rev?: string;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
  docType?: DocType;
};

type SongV2AuditFields = Pick<DBItem, "createdAt" | "updatedAt" | "createdBy" | "updatedBy">;

/** Song-level data for the fragmented song representation. */
export type SongV2RootDocument = SongV2AuditFields & {
  _id: string;
  _rev?: string;
  docType: "song-v2-root";
  songId: string;
  songSchemaVersion: 2;
  name: string;
  shouldSkipTitle?: boolean;
  selectedArrangement: number;
  arrangementIds: string[];
  /** A retained tombstone prevents a legacy predecessor from becoming authoritative again. */
  deletedAt?: string;
  background?: string;
  shouldSendTo?: ShouldSendTo;
  songMetadata?: SongMetadata;
  songLinks?: SongLink[];
  songAudio?: SongAudio;
};

/** Arrangement-authored data and the explicit order of its slide references. */
export type SongV2ArrangementDocument = SongV2AuditFields & {
  _id: string;
  _rev?: string;
  docType: "song-v2-arrangement";
  songId: string;
  arrangementId: string;
  name: string;
  formattedLyrics: Arrangment["formattedLyrics"];
  songOrder: Arrangment["songOrder"];
  monitorLayout?: MonitorLayout;
  slideIds: string[];
};

/** One authored slide is the smallest independently conflicting content unit. */
export type SongV2SlideDocument = Omit<
  ItemSlideType,
  "monitorCurrentBandBoxes" | "monitorNextBandBoxes"
> & SongV2AuditFields & {
  _id: string;
  _rev?: string;
  docType: "song-v2-slide";
  songId: string;
  arrangementId: string;
};

export type SongV2Documents = {
  root: SongV2RootDocument;
  arrangements: SongV2ArrangementDocument[];
  slides: SongV2SlideDocument[];
};

export type SongMetadata = {
  source: "lrclib" | "genius" | "lyricsovh" | "manual";
  lrclibId?: number;
  geniusId?: number;
  geniusUrl?: string;
  lyricsOvhKey?: string;
  trackName: string;
  artistName: string;
  authors?: string;
  ccliSongNumber?: string;
  copyright?: string;
  publisher?: string;
  importFilename?: string;
  albumName?: string;
  key?: string;
  durationMs?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
  importedAt: string;
};

/** An operator-maintained external resource for a song, such as a chart or tutorial. */
export type SongLinkSegment = {
  id: string;
  label?: string;
  startSeconds: number;
  endSeconds?: number;
};

export type SongLink = {
  id: string;
  label?: string;
  url: string;
  /** Optional YouTube duration captured when the link was selected from search. */
  durationSeconds?: number;
  /** Optional replay ranges for a YouTube resource. Times are absolute seconds. */
  segments?: SongLinkSegment[];
};

/** Durable R2 metadata for one original MP3; never persist signed delivery URLs. */
export type SongAudio = {
  id: string;
  key: string;
  fileName: string;
  contentType: "audio/mpeg";
  sizeBytes: number;
  uploadedAt: string;
};

export type DBHeading = {
  _id: string;
  name: string;
  type: "heading";
  _rev?: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type ItemType =
  | "song"
  | "free"
  | "bible"
  | "timer"
  | "service-time"
  | "image"
  | "heading"
  | "";
export type TimerStatus = "running" | "paused" | "stopped";
export type TimerType = "timer" | "countdown";
export type TimerInfo = {
  hostId: string;
  time?: number;
  id: string;
  name: string;
  color?: string;
  duration?: number;
  countdownTime?: string;
  timerType: TimerType;
  status: TimerStatus;
  isActive: boolean;
  remainingTime: number;
  startedAt?: string;
  endTime?: string;
  showMinutesOnly?: boolean;
};

export type ShouldSendTo = {
  projector: boolean;
  monitor: boolean;
  stream: boolean;
  /** Displays this item sends to. Empty/absent = built-in of each enabled surface. */
  outputIds?: string[];
};

export type ItemProperties = {
  name: string;
  type: ItemType;
  _id: string;
  shouldSkipTitle?: boolean;
  selectedArrangement: number;
  background?: string;
  arrangements: Arrangment[];
  /** Used by non-song items. Songs use arrangement slides. */
  slides: ItemSlideType[];
  /** Compact monitor sizing for non-song items. Songs store this per arrangement. */
  monitorLayout?: MonitorLayout;
  bibleInfo?: BibleInfo;
  timerInfo?: TimerInfo;
  shouldSendTo: ShouldSendTo;
  formattedSections?: FormattedSection[]; // For free form items
  songMetadata?: SongMetadata;
  songLinks?: SongLink[];
  songAudio?: SongAudio;
};

export type BibleFontMode = "fit" | "separate" | "multiple";

/** Runtime owner for an active editor item; never written to the document. */
export type ItemContentOwner = {
  scopeId: string;
  databaseKey: string;
  churchId: string;
  /** Stable account identity prevents retained local mutations crossing users. */
  accountId?: string;
};

export type BibleInfo = {
  book: string;
  chapter: string;
  version: string;
  verses: verseType[];
  fontMode: BibleFontMode;
};

export type ItemState = ItemProperties & {
  contentOwner?: ItemContentOwner;
  /** Physical storage representation of the active item, when the document has one. */
  docType?: DocType;
  listId?: string;
  selectedSlide: number;
  selectedBox: number;
  isLyricsEditorOpen?: boolean;
  isLoading?: boolean;
  isSectionLoading?: boolean;
  isItemFormatting?: boolean;
  hasPendingUpdate?: boolean;
  hasRemoteUpdate?: boolean;
  /** Local-only identifier for the latest failed autosave, used to offer a retry. */
  itemPersistenceError?: number | null;
  remoteUpdateReason?: "song-version-transition" | "song-content-conflict" | "song-recovery-discard-failed" | null;
  baseItem?: DBItem | null;
  pendingRemoteItem?: DBItem | null;
  /** When set, SlideEditor should focus this box index then clear. Used after format when slide count changes. */
  restoreFocusToBox?: number | null;
  /** Editor-only: slide ids selected for subset background apply/clear (media actions). */
  backgroundTargetSlideIds?: string[];
  /** Anchor for Shift+click range selection on the slide rail. */
  backgroundTargetRangeAnchorId?: string | null;
  /** Mobile: taps toggle background targets instead of changing the active slide. */
  mobileBackgroundTargetSelectMode?: boolean;
};

export type Arrangment = {
  name: string;
  formattedLyrics: FormattedLyrics[];
  songOrder: SongOrder[];
  monitorLayout?: MonitorLayout;
  slides: ItemSlideType[];
  id: string;
};

export type FormattedLyrics = {
  type: string;
  name: string;
  words: string;
  textDocument?: SlideTextDocument;
  slideSpan: number;
  id: string;
};

export type FormattedSection = {
  sectionNum: number;
  name?: string;
  words: string;
  textDocument?: SlideTextDocument;
  slideSpan: number;
  id?: string;
};

export type SongOrder = {
  id: string;
  name: string;
};

export type Presentation = {
  type: string;
  name: string;
  slide: ItemSlideType | null;
  /** When monitor "display next slide" is on, the slide after the current one */
  nextSlide?: ItemSlideType | null;
  /** How we navigated: 'next' = adjacent forward (slide up), 'prev' = adjacent back (slide down), 'jump' = non-adjacent (fade) */
  transitionDirection?: "next" | "prev" | "jump";
  time?: number;
  displayType?: DisplayType;
  participantOverlayInfo?: OverlayInfo;
  stbOverlayInfo?: OverlayInfo;
  bibleDisplayInfo?: BibleDisplayInfo;
  timerId?: string;
  /** Item _id so we can look up slides (e.g. wrap-up slide when timer expires) */
  itemId?: string;
  /** Outline row (listId) the live item came from — disambiguates the same item scheduled more than once. Monitor only. */
  listId?: string;
  /** 0-based index of the live slide within the item deck (producer progress chrome). */
  slideIndex?: number;
  /** Total slides in the item deck when this presentation was sent. */
  slideCount?: number;
  /** Bible only, next-slide layout: box at index 2 (reference) shown in clock/timer band */
  bibleInfoBox?: Box | null;
  qrCodeOverlayInfo?: OverlayInfo;
  imageOverlayInfo?: OverlayInfo;
  formattedTextDisplayInfo?: FormattedTextDisplayInfo;
  boardPostStreamInfo?: BoardPostStreamInfo;
  localVideoInput?: LocalVideoInputPresentation;
  videoPlayback?: VideoBackgroundPlaybackCue;
};

export type BoardPostStreamInfo = {
  author: string;
  authorHexColor: string;
  text: string;
  backgroundColor?: string;
  fontSize?: number;
  duration?: number;
  time?: number;
  /** Monotonic sequence for stream overlay ordering across independently synced lanes. */
  transitionSequence?: number;
};

export type RestreamConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export type RestreamSessionSuggestionReason =
  | "day_boundary"
  | "possible_new_service";

export type RestreamSessionSuggestion = {
  reason: RestreamSessionSuggestionReason | string;
  message: string;
  suggestedAt?: number;
  fingerprint?: string;
};

export type RestreamSession = {
  churchId: string;
  database: string;
  sessionId: string;
  startedAt: number;
  lastEventAt?: number;
  lastMessageAt?: number;
  messageCount: number;
  enabled: boolean;
  connected: boolean;
  connectionState: RestreamConnectionState;
  accountLabel: string;
  streamTitle?: string;
  lastError: string;
  connectionIssues?: string[];
  activeConnectionCount?: number;
  totalConnectionCount?: number;
  platformSummary: string[];
  restreamEventId?: string;
  sessionSuggestion?: RestreamSessionSuggestion | null;
};

export type RestreamMessageKind = "viewer_message" | "moderator_reply";

export type RestreamMessage = {
  id: string;
  churchId: string;
  database: string;
  sessionId: string;
  platform: string;
  connectionIdentifier: string;
  author: string;
  authorAvatarUrl?: string;
  text: string;
  postedAt: number;
  receivedAt: number;
  rawEventType: string;
  kind: RestreamMessageKind;
  isHighlighted: boolean;
  hidden: boolean;
  highlightedAt?: number;
  hiddenAt?: number;
  clientReplyUuid?: string;
  replyUuid?: string;
  replyDeliveryStatus?: "sending" | "sent" | "failed";
  replyFailureReason?: string;
  failedConnectionIdentifier?: string;
};

export type BoardDisplayItem = {
  id: string;
  source: "board" | "restream";
  sourceLabel: string;
  author: string;
  text: string;
  timestamp: number;
};

export type FormattedTextDisplayInfo = {
  backgroundColor?: string;
  textColor?: string;
  fontSize?: number;
  time?: number;
  text?: string;
  paddingX?: number;
  paddingY?: number;
  align?: "left" | "right" | "center";
  isBold?: boolean;
  isItalic?: boolean;
};

export type BibleDisplayInfo = {
  title: string;
  text: string;
  time?: number;
};

// Timer scheduling for management UI
export type RecurrenceType = "one_time" | "weekly" | "monthly" | "multi_weekly";

/** One entry in a multi-day weekly schedule: which day and what time (HH:mm). */
export type MultiWeeklyDay = {
  day: Weekday;
  time: string;
};
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // Sunday=0
export type MonthWeekOrdinal = 1 | 2 | 3 | 4 | 5; // 5 = last if exists
export type ServiceTimePosition =
  | "top-right"
  | "top-left"
  | "bottom-right"
  | "bottom-left"
  | "center";

/**
 * How many of a given team position a service needs filled, and optionally a
 * minimum experience level for the slot.
 */
export type PositionRequirement = {
  positionId: string;
  /** Core slots that are expected to be filled for every occurrence. */
  count: number;
  minLevelId?: string;
};

export type ServiceTime = {
  id: string;
  name: string;
  timerType: "countdown";
  color?: string;
  background?: string;
  reccurence: RecurrenceType;
  // time stored as HH:mm (24h)
  time?: string;
  // one-time date ISO string
  dateTimeISO?: string;
  // override date ISO string (takes precedence over dateTimeISO, cleared when time passes)
  overrideDateTimeISO?: string;
  // weekly
  dayOfWeek?: Weekday;
  // multi_weekly
  daysOfWeek?: MultiWeeklyDay[];
  // Optional inclusive bounds for recurring services (plain YYYY-MM-DD).
  // After endDateISO the service is inactive for pickers/timers.
  startDateISO?: string;
  endDateISO?: string;
  // monthly nth weekday
  ordinal?: MonthWeekOrdinal;
  weekday?: Weekday;
  position?: ServiceTimePosition;
  nameFontSize?: number;
  timeFontSize?: number;
  shouldShowName?: boolean;
  // which team positions (and how many) this service needs filled in schedules
  positionRequirements?: PositionRequirement[];
  // template automatically used when the first plan for an occurrence is opened
  defaultPlanTemplateId?: string;
  /** Confirmed Planning Center service type used for recurring plan discovery. */
  planningCenterServiceTypeId?: string;
  // services sharing a non-empty serviceGroupId are "combined": when they fall on
  // the same date they merge into one schedule occurrence with a single shared set
  // of assignment cells (e.g. back-to-back 9am + 11am Sunday services).
  serviceGroupId?: string;
  /** Archived services stay in history but are unavailable for future scheduling. */
  archivedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type OverlayFormatting = {
  backgroundColor?: string;
  borderColor?: string;
  borderType?: "solid" | "dashed" | "dotted";
  borderLeftWidth?: number;
  borderLeftColor?: string;
  borderRightWidth?: number;
  borderRightColor?: string;
  borderTopWidth?: number;
  borderTopColor?: string;
  borderBottomWidth?: number;
  borderBottomColor?: string;
  borderRadius?: string;
  borderRadiusTopLeft?: string;
  borderRadiusTopRight?: string;
  borderRadiusBottomLeft?: string;
  borderRadiusBottomRight?: string;
  paddingTop?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paddingRight?: number;
  marginTop?: number | "auto" | "unset";
  marginBottom?: number | "auto" | "unset";
  marginLeft?: number | "auto" | "unset";
  marginRight?: number | "auto" | "unset";
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  fontSize?: number;
  fontColor?: string;
  fontWeight?: number;
  fontStyle?: "normal" | "italic";
  textAlign?: "left" | "right" | "center";
  maxWidth?: number | string;
  maxHeight?: number | string;
  minWidth?: number | string;
  minHeight?: number | string;
  width?: number | string;
  height?: number | string;
  gap?: number;
  display?: "flex" | "block";
  flexDirection?: "row" | "column";
  justifyContent?:
    | "flex-start"
    | "flex-end"
    | "center"
    | "space-between"
    | "space-around";
  alignItems?: "flex-start" | "flex-end" | "center" | "baseline" | "stretch";
  flexWrap?: "nowrap" | "wrap" | "wrap-reverse";
  children?: OverlayChild[];
  /** Participant overlay only: horizontal position on screen */
  participantOverlayPosition?: "left" | "center" | "right";
};

export type OverlayChild = Omit<OverlayFormatting, "children"> & {
  label?: string;
};

export type OverlayType =
  | "participant"
  | "stick-to-bottom"
  | "qr-code"
  | "image";

export type OverlayInfo = {
  // participant
  name?: string;
  title?: string;
  event?: string;
  // stick-to-bottom
  heading?: string;
  subHeading?: string;
  // qr-code
  url?: string;
  description?: string;
  // image
  imageUrl?: string;
  // shared
  duration?: number;
  type?: OverlayType;
  time?: number;
  /** Monotonic sequence for stream overlay ordering across independently synced lanes. */
  transitionSequence?: number;
  id: string;
  formatting?: OverlayFormatting;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
  /** Legacy provenance retained when loading old overlays; it never controls matching. */
  servicePlanSource?: {
    planKey: string;
    elementId: string;
    candidateId: string;
  };
  /** Legacy sync metadata retained for stored-data compatibility; current sync ignores it. */
  servicePlanBaseline?: Partial<Record<"name" | "title" | "event", string>>;
  /** Legacy sync metadata retained for stored-data compatibility; current sync ignores it. */
  servicePlanOverrides?: Partial<Record<"name" | "title" | "event", boolean>>;
};

export type DBOverlay = OverlayInfo & {
  _id: string;
  _rev: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

/** Keys for overlay history buckets: overlayType.field. Used for suggestions. */
export type OverlayHistoryKey =
  | "participant.name"
  | "participant.title"
  | "participant.event"
  | "stick-to-bottom.heading"
  | "stick-to-bottom.subHeading"
  | "qr-code.url"
  | "qr-code.description"
  | "image.name";

/** Per-key history doc for overlay fields. _id = getOverlayHistoryDocId(key). */
export const OVERLAY_HISTORY_ID_PREFIX = "overlay-history-";

export function getOverlayHistoryDocId(key: OverlayHistoryKey): string {
  return OVERLAY_HISTORY_ID_PREFIX + encodeURIComponent(key);
}

export type DBOverlayHistory = {
  _id: string;
  _rev?: string;
  key: OverlayHistoryKey;
  values: string[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type CreditsInfo = {
  text: string;
  heading: string;
  id: string;
  hidden?: boolean;
  /** Last value committed by credit generation; retained for safe regeneration. */
  generatedBaselineText?: string;
  generatedSource?: string;
  /** Set when an operator edits generated text away from its baseline. */
  generatedTextOverridden?: boolean;
};

export type DisplayType =
  | "projector"
  | "monitor"
  | "stream"
  | "editor"
  | "slide";

export type verseType = {
  name: string;
  index: number;
  text?: string;
};

export type BibleChapter = {
  key: string;
  version: string;
  book: string;
  name: string;
  index: number;
  verses: verseType[];
  lastUpdated: string;
  isFromBibleGateway: boolean;
};

export type chapterType = {
  name: string;
  verses: verseType[];
  index: number;
  isFromBibleGateway?: boolean;
  lastUpdated?: string;
};

export type bookType = {
  name: string;
  chapters: chapterType[];
  index: number;
};

export type bibleType = {
  books: bookType[];
};

export type PreferenceBackground = {
  background: string;
  mediaInfo?: MediaType;
};

export type PreferencesType = {
  defaultSongBackground: PreferenceBackground;
  defaultTimerBackground: PreferenceBackground;
  defaultBibleBackground: PreferenceBackground;
  defaultFreeFormBackground: PreferenceBackground;
  defaultSongBackgroundBrightness: number;
  defaultTimerBackgroundBrightness: number;
  defaultBibleBackgroundBrightness: number;
  defaultFreeFormBackgroundBrightness: number;
  defaultSlidesPerRow: number;
  defaultSlidesPerRowMobile: number;
  defaultSlidesPerRowMusic: number;
  defaultSlidesPerRowMusicMobile: number;
  defaultFormattedLyricsPerRow: number;
  defaultMediaItemsPerRow: number;
  defaultShouldShowItemEditor: boolean;
  defaultIsMediaExpanded: boolean;
  defaultBibleFontMode: BibleFontMode;
  defaultFreeFormFontMode: OverflowMode;
  /**
   * Overlay controller: which push displays receive overlays / board posts.
   * Empty means every live stream (pre-choice behavior).
   */
  overlayTargetOutputIds?: string[];
};

export type MonitorSettingsType = {
  showClock: boolean;
  showTimer: boolean;
  showNextSlide: boolean;
  clockFontSize: number;
  timerFontSize: number;
  timerId: string | null;
};

export type MonitorLayoutMode = "content-only" | "full-monitor";

export type ScrollbarWidth = "thin" | "auto" | "none";

export type ItemList = {
  name: string;
  _id: string;
  /**
   * Which controller this outline belongs to. Absent means the presentation
   * controller (legacy outlines and the overlay controller's shared pool).
   */
  controllerScope?: string;
};

/**
 * The saved service plan this controller outline was last synced from.
 *
 * This belongs to the derived outline rather than the church-wide plan: one
 * plan may be used by more than one workstation or outline, while an outline
 * should reopen in the same plan context the operator deliberately chose.
 */
export type ServicePlanOutlineBinding = {
  planKey: string;
  planName: string;
  linkedAt: string;
};

export type DBItemList = {
  name: string;
  _id: string;
  _rev: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type ItemListDetails = {
  _id: string;
  name: string;
  items: ServiceItem[];
  overlays: string[];
  serviceOutline?: ServiceOutline;
  servicePlanBinding?: ServicePlanOutlineBinding;
};

export type ItemLists = {
  itemLists: ItemList[];
  activeList: ItemList;
  /**
   * Legacy last-opened metadata from older clients. Current clients keep
   * outline selection locally and preserve this field only on unrelated writes.
   */
  selectedIdByScope?: Record<string, string>;
  _id: string;
};

export type DBItemLists = {
  itemLists: ItemList[];
  activeList: ItemList;
  selectedIdByScope?: Record<string, string>;
  _id: string;
  _rev: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBItemListDetails = ItemListDetails & {
  _rev: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

/** Pouch `_id` for the slim defaults doc (backgrounds, grid defaults, etc.). */
export const PREFERENCES_POUCH_ID = "preferences" as const;

/** Pouch `_id` for quick links only. */
export const QUICK_LINKS_POUCH_ID = "quickLinks" as const;

/** Pouch `_id` for monitor band / clock settings only. */
export const MONITOR_SETTINGS_POUCH_ID = "monitorSettings" as const;

/** Pouch `_id` for last-selected media library folder per route. */
export const MEDIA_ROUTE_FOLDERS_POUCH_ID = "mediaRouteFolders" as const;
export const CONTROLLER_MEDIA_ROUTE_FOLDERS_PREFIX = "mediaRouteFolders:" as const;

export function getControllerMediaRouteFoldersDocId(controllerProfileId: string): string {
  return `${CONTROLLER_MEDIA_ROUTE_FOLDERS_PREFIX}${encodeURIComponent(controllerProfileId)}`;
}

export function isControllerMediaRouteFoldersDocId(id: unknown): boolean {
  if (typeof id !== "string" || !id.startsWith(CONTROLLER_MEDIA_ROUTE_FOLDERS_PREFIX)) return false;
  const encoded = id.slice(CONTROLLER_MEDIA_ROUTE_FOLDERS_PREFIX.length);
  if (!encoded) return false;
  try {
    return encodeURIComponent(decodeURIComponent(encoded)) === encoded;
  } catch {
    return false;
  }
}

/** Slim preferences document (split layout). */
export type DBPreferences = {
  _id: typeof PREFERENCES_POUCH_ID;
  _rev: string;
  preferences: PreferencesType;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBQuickLinksDoc = {
  _id: typeof QUICK_LINKS_POUCH_ID;
  _rev: string;
  quickLinks: QuickLinkType[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBMonitorSettingsDoc = {
  _id: typeof MONITOR_SETTINGS_POUCH_ID;
  _rev: string;
  monitorSettings: MonitorSettingsType;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBMediaRouteFoldersDoc = {
  _id: typeof MEDIA_ROUTE_FOLDERS_POUCH_ID;
  _rev: string;
  mediaRouteFolders: Partial<Record<MediaRouteKey, string | null>>;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBControllerMediaRouteFoldersDoc = {
  _id: string;
  _rev?: string;
  controllerProfileId: string;
  mediaRouteFolders: Partial<Record<MediaRouteKey, string | null>>;
  createdAt?: string;
  updatedAt?: string;
  docType: "mediaRouteFolders";
};

/** Any Pouch doc that can update the preferences slice from local sync. */
export type PreferencesClusterRemoteDoc =
  | DBPreferences
  | DBQuickLinksDoc
  | DBMonitorSettingsDoc
  | DBMediaRouteFoldersDoc
  | DBControllerMediaRouteFoldersDoc;

/** Prefix for outline-scoped credits index docs. Legacy global index uses `_id: "credits"`. */
export const CREDITS_OUTLINE_INDEX_PREFIX = "credits-outline-";

export function getCreditsDocId(outlineId: string): string {
  return CREDITS_OUTLINE_INDEX_PREFIX + encodeURIComponent(outlineId);
}

/** Pouch _id for a credit row scoped to an outline (logical `id` is still `CreditsInfo.id`). */
export function getCreditDocId(outlineId: string, creditId: string): string {
  return `${CREDITS_OUTLINE_INDEX_PREFIX}${encodeURIComponent(outlineId)}-credit-${creditId}`;
}

/** True if _id is an outline-scoped credit row (not the legacy `credit-${id}` format). */
export function isOutlineScopedCreditDocId(id: string): boolean {
  return id.startsWith(CREDITS_OUTLINE_INDEX_PREFIX) && id.includes("-credit-");
}

/** Index doc for credits: ordered credit ids. Each credit is stored as a separate doc (DBCredit). */
export type DBCredits = {
  _id: string;
  _rev: string;
  /** Set for outline-scoped index docs; omit on legacy `_id: "credits"`. */
  outlineId?: string;
  creditIds: string[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

/** Per-heading history doc. _id = getCreditHistoryDocId(heading). */
export const CREDIT_HISTORY_ID_PREFIX = "credit-history-";

export function getCreditHistoryDocId(heading: string): string {
  return CREDIT_HISTORY_ID_PREFIX + encodeURIComponent(heading);
}

export type DBCreditHistory = {
  _id: string;
  _rev?: string;
  heading: string;
  lines: string[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

/** Single credit document. Scoped: _id from getCreditDocId; legacy: `credit-${id}`. */
export type DBCredit = CreditsInfo & {
  _id: string;
  _rev?: string;
  /** Set for outline-scoped credit docs. */
  outlineId?: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBAllItems = {
  _id: string;
  _rev: string;
  items: ServiceItem[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type LocalVideoCaptureKind = "device" | "screen" | "window";

export type LocalVideoInputMediaSource = {
  kind: "local-video-input";
  /** Stable logical source id saved with the item; never a browser deviceId. */
  sourceId: string;
  label: string;
  captureKind?: LocalVideoCaptureKind;
  fit?: "contain" | "cover";
  /** Outputs that normally carry programme audio may play the locally bound input. */
  audioEnabled?: boolean;
  /** Workstation that holds the hardware binding. */
  ownerDeviceId?: string;
  ownerLabel?: string;
};

export type SlideMediaSource = LocalVideoInputMediaSource;

/** Durable metadata for a video file whose bytes remain on one workstation. */
export type LocalVideoFileReference = {
  id: string;
  contentRevision?: string;
  /** Safe to share as metadata; native source paths remain in the device registry. */
  storageMode?: "managed" | "linked";
  contentHash?: string;
  ownerDeviceId: string;
  ownerLabel: string;
  fileName: string;
  contentType: string;
  storagePolicy: LocalAssetStoragePolicy;
  /** Local video files follow the same programme-audio default as USB inputs. */
  audioEnabled?: boolean;
  /** Optional portable copy attached after a background/cloud upload. */
  cloudUrl?: string;
  cloudMediaId?: string;
  /** Use the cloud-transcoded playback URL when the original codec is local-unplayable. */
  preferCloudPlayback?: boolean;
};

export type LocalVideoInputPresentation = {
  /** Resolves to a hardware device id only in the owning browser profile. */
  sourceId: string;
  deviceLabel: string;
  ownerDeviceId: string;
  ownerLabel: string;
  /** Lets every surface word status copy for hardware inputs vs. desktop shares. */
  captureKind?: LocalVideoCaptureKind;
  fit?: "contain" | "cover";
  audioEnabled?: boolean;
};

export type VideoBackgroundSendMode = "restart" | "continue";

export type VideoBackgroundPlaybackCue = {
  /** Stable identity of the file/HLS video this cue belongs to. */
  mediaKey: string;
  /** Playhead at `atServerMs`. */
  positionSeconds: number;
  paused: boolean;
  /** Legacy cues loop; new sends carry the effective slide preference. */
  loop?: boolean;
  /** Policy update for cue-less playback; do not apply a transport clock. */
  loopOnly?: boolean;
  /** True when a loop-only cue was sampled from a transmitting output's live playhead. */
  hasLiveClock?: boolean;
  /** Apply play/pause and loop policy at each output's own playhead; ignore the supplied clock. */
  preserveOutputPosition?: boolean;
  atServerMs: number;
  /** Bumped on every send so live players can re-apply the same position. */
  generation: number;
  /**
   * When false and the same video is already playing, keep the live playhead
   * (lyric advances). When true, seek to the cue — restart, first send, or
   * the operator changed preview playback since the last send.
   */
  applySeek: boolean;
};

export type LocalAssetStoragePolicy = "local-only" | "local-and-cloud";

/**
 * Safe metadata for a device-owned image. The image bytes and original file
 * path never enter persisted outline documents or synchronized presentation
 * state.
 */
export type LocalImageAssetReference = {
  id: string;
  /** Stable revision of the local bytes; changes on relink, not cloud attach. */
  contentRevision?: string;
  ownerDeviceId: string;
  ownerLabel: string;
  fileName: string;
  contentType: string;
  storagePolicy: LocalAssetStoragePolicy;
  /** Present after the optional background upload completes. */
  cloudUrl?: string;
  cloudMediaId?: string;
  /** Cloudinary identity for deleting this image without changing its parent Media identity. */
  cloudPublicId?: string;
};

export type MediaCloudUploadRequest = {
  requestedAt: string;
  requestedByDeviceId: string;
  requestedByLabel: string;
};

export type CanvaMediaSource = {
  designId: string;
  designTitle: string;
  revision: number;
  format: "png" | "mp4";
  pageNumbers: number[];
};

export type LinkedVideoReplacementSnapshot = Pick<MediaType,
  "width" | "height" | "duration" | "format" | "background" | "thumbnail" | "placeholderImage" |
  "muxAssetId" | "muxPlaybackId" | "providerStorage" | "localVideoFile" | "updatedAt">;

export type MediaType = {
  /** Durable retirement checkpoint, written with a linked-source replacement. */
  pendingLinkedVideoCleanup?: Array<{
    localAssetId: string;
    muxAssetIds: string[];
    linkedAssetId: string;
    contentHash: string;
    previousContentHash?: string;
    nativePreviousContentHash?: string;
    contentChanged: boolean;
    previousFields: LinkedVideoReplacementSnapshot;
    proposedFields?: LinkedVideoReplacementSnapshot;
    rolledBack?: boolean;
  }>;

  path: string;
  createdAt: string;
  updatedAt: string;
  format: string;
  height: number;
  width: number;
  name: string;
  publicId: string;
  type: "image" | "video";
  id: string;
  background: string;
  thumbnail: string;
  placeholderImage?: string;
  frameRate?: number;
  hasAudio?: boolean;
  duration?: number;
  source?: "cloudinary" | "mux" | "local";
  localImage?: LocalImageAssetReference;
  localVideoFile?: LocalVideoFileReference;
  localVideoInput?: LocalVideoInputMediaSource;
  muxPlaybackId?: string;
  muxAssetId?: string;
  providerStorage?: {
    provider: "cloudinary" | "mux";
    assetId: string;
    churchId: string;
    permanent: true;
    publicId?: string;
    bytes?: number;
    durationSeconds?: number;
  };
  /** Stable identity for an asset copied from Canva. */
  canvaImportKey?: string;
  /** Source metadata used to check and refresh Canva imports. */
  canvaSource?: CanvaMediaSource;
  /** App media library folder; root / unset = null */
  folderId?: string | null;
  /** Temporary ownership marker for a Keep Contents folder relocation. */
  _keepContentsRehomeOperationId?: string;
  cloudUploadRequest?: MediaCloudUploadRequest | null;
};

export type MediaFolder = {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Temporary ownership marker for a Keep Contents folder relocation. */
  _keepContentsRehomeOperationId?: string;
};

/** Last media folder when editing a specific item kind in a presentation workspace. */
export type ControllerItemMediaRouteKey =
  | "controller-item-song"
  | "controller-item-free"
  | "controller-item-bible"
  | "controller-item-timer"
  | "controller-item-image"
  | "controller-item-heading"
  | "controller-item-unknown";

/** Keys for persisting last-selected media folder per controller surface. */
export type MediaRouteKey =
  | "controller-default"
  | ControllerItemMediaRouteKey
  | "controller-overlays"
  | "controller-settings"
  | "overlay-controller";

export type DBMedia = {
  _id: string;
  _rev: string;
  list: MediaType[];
  folders?: MediaFolder[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

// Overlay Templates
export type SavedTemplate = {
  id: string;
  name: string;
  formatting: OverlayFormatting;
  createdAt: string;
  updatedAt: string;
};

export type TemplatesByType = Record<OverlayType, SavedTemplate[]>;

/** The saved custom template that supplies defaults for each overlay type. */
export type DefaultTemplateIdsByType = Partial<Record<OverlayType, string>>;

export type DBOverlayTemplates = {
  _id: string;
  _rev: string;
  templatesByType: TemplatesByType;
  defaultTemplateIdsByType?: DefaultTemplateIdsByType;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBBibleChapter = BibleChapter & {
  _id: string;
  _rev: string;
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBServices = {
  _id: string;
  _rev: string;
  list: ServiceTime[];
  createdAt?: string;
  updatedAt?: string;
  docType?: DocType;
};

export type DBBoardAlias = {
  _id: string;
  _rev?: string;
  type: "alias";
  docType?: DocType;
  aliasId: string;
  incarnationId?: string;
  title: string;
  database: string;
  currentBoardId: string;
  history: string[];
  schemaVersion?: number;
  sessions?: DBBoardSession[];
  legacyCleanupPending?: boolean;
  deletionPending?: boolean;
  deletionCurrentBoardId?: string;
  deletionRetryable?: boolean;
  deletionStartedAt?: number;
  presentationFontScale?: number;
  createdAt: number;
  updatedAt: number;
};

export type DBBoard = {
  _id: string;
  _rev?: string;
  type: "board";
  docType?: DocType;
  id: string;
  aliasId: string;
  database: string;
  createdAt: number;
  archived: boolean;
};

export type DBBoardSession = DBBoard & {
  archivedAt?: number;
  posts: DBBoardPost[];
};

export type DBBoardPost = {
  _id: string;
  _rev?: string;
  type: "post";
  docType?: DocType;
  id: string;
  aliasId: string;
  boardId: string;
  database: string;
  text: string;
  author: string;
  /** Stable id for this device/session; used to allow reusing the same display name across own posts. */
  authorId?: string;
  timestamp: number;
  /** Present when the author edited the message after posting. */
  editedAt?: number;
  /** Soft-removed by author; still visible to moderators. */
  deleted?: boolean;
  deletedAt?: number;
  hidden: boolean;
  highlighted: boolean;
};

export type DBDoc =
  | DBMedia
  | DBItemLists
  | DBItemListDetails
  | DBAllItems
  | DBItem
  | DBMedia
  | DBOverlay
  | DBPreferences
  | DBQuickLinksDoc
  | DBMonitorSettingsDoc
  | DBMediaRouteFoldersDoc
  | DBControllerMediaRouteFoldersDoc
  | DBCredits
  | DBCredit
  | DBCreditHistory
  | DBOverlayHistory
  | DBBibleChapter
  | DBItemList
  | DBServices
  | DBBoardAlias
  | DBBoard
  | DBBoardPost;

export type allDocsType = {
  offset: number;
  total_rows: number;
  rows: {
    id: string;
    key: string;
    doc: DBDoc;
  }[];
};

export type Instance = {
  database: string;
  hostId: string;
  isOnController: boolean;
  lastActive: string;
  user: string;
  name?: string;
  sessionKind?: "human" | "workstation" | "display" | null;
  deviceLabel?: string | null;
  presenceSurface?: "controller" | "display" | null;
  presenceRoute?: string | null;
};
