<script lang="ts">
  import { flushSync, onDestroy, tick, untrack } from "svelte";
  import type {
    JazzDocsIpc,
    PdfAnnotation,
    PdfBookmarkItem,
    PdfFormFieldInfo,
    PdfImagePlacement,
    PdfNormalizedPoint,
    PdfNormalizedRect,
    PdfSearchMatch,
    PdfTextBlock,
    PdfTextEdit,
    PdfTextSpan,
  } from "../lib/ipc";
  import {
    clampImageRect,
    clampImageResizeRect,
    DEFAULT_IMAGE_HEIGHT_NORM,
    DEFAULT_IMAGE_WIDTH_NORM,
    imageContentStyle,
    nextUniqueImageId,
  } from "../lib/pdfContentEdits";
  import { isSideways } from "../lib/pdfGeometry";
  import {
    annotationDisplayLabel,
    annotationKindLabel,
    annotationScrollTop,
    buildSmoothSvgPath,
    clampHighlightBrushOpacity,
    clampTextBoxRect,
    clampTextBoxResizeRect,
    computeInkBounds,
    DEFAULT_HIGHLIGHT_BRUSH_WIDTH,
    DEFAULT_HIGHLIGHT_COLOR,
    DEFAULT_INK_COLOR,
    DEFAULT_INK_STROKE_WIDTH,
    DEFAULT_NOTE_COLOR,
    DEFAULT_STRIKETHROUGH_COLOR,
    DEFAULT_TEXT_BOX_COLOR,
    DEFAULT_TEXT_BOX_FONT_SIZE,
    DEFAULT_TEXT_BOX_HEIGHT_NORM,
    DEFAULT_TEXT_BOX_WIDTH_NORM,
    DEFAULT_UNDERLINE_COLOR,
    extractSelectionFromPdfPages,
    HIGHLIGHT_BRUSH_OPACITY,
    HIGHLIGHT_BRUSH_THICKNESS_OPTIONS,
    HIGHLIGHT_PALETTE,
    INK_PALETTE,
    INK_THICKNESS_OPTIONS,
    isHighlightBrushAnnotation,
    isTextMarkupKind,
    MAX_HIGHLIGHT_BRUSH_OPACITY,
    MIN_HIGHLIGHT_BRUSH_OPACITY,
    nextUniqueAnnotationId,
    NOTE_PIN_SIZE_NORM,
    sameHexColor,
    snapStraightStrokePoint,
    textBaselineSide,
    type PdfTextSelectionResult,
  } from "../lib/pdfAnnotations";
  import {
    addBookmarkToTree,
    deleteBookmarkInTree,
    nextUniqueBookmarkId,
    renameBookmarkInTree,
    reorderBookmarkInTree,
  } from "../lib/pdfBookmarks";
  import {
    bookmarkDestinationToScrollTop,
    BoundedPageCache,
    clampPdfZoom,
    computeCursorCenteredScroll,
    computeFitWidthZoom,
    computeHiDpiPixelWidth,
    computePageLayout,
    computeStageWidth,
    computeVisiblePageRange,
    isSupersededError,
    orderLayoutsFromViewportCenter,
    releaseRenderedPage,
    scrollTopToBookmarkLocation,
    type PdfPageLayout,
  } from "../lib/pdfViewport";
  import { keepTyping } from "../lib/keepTyping";
  import { followId, followKeys, type PdfFollowedIds } from "../lib/pdfNewerEdits";
  import type { PdfDocumentSession } from "../lib/pdfSession.svelte";
  import BookmarksDrawer from "./BookmarksDrawer.svelte";
  import FindReplaceBar from "./FindReplaceBar.svelte";
  import PdfAnnotationStrip, {
    type PdfAnnotationTool,
  } from "./PdfAnnotationStrip.svelte";
  import PdfPageManager from "./PdfPageManager.svelte";
  import PdfPageNavigator from "./PdfPageNavigator.svelte";
  import PdfTextLayer from "./PdfTextLayer.svelte";

  const ZOOM_RENDER_DEBOUNCE_MS = 90;
  const SCROLL_RENDER_SETTLE_MS = 85;
  const SEARCH_DEBOUNCE_MS = 120;
  const MAX_CACHED_TEXT_PAGES = 32;

  interface Props {
    ipc: JazzDocsIpc;
    session: PdfDocumentSession;
    findBarOpen: boolean;
    bookmarksDrawerOpen: boolean;
    onUnlock: (password: string) => Promise<void>;
    onCancelUnlock: () => void;
    onCloseFindBar: () => void;
    onCloseBookmarksDrawer: () => void;
    onError: (message: string) => void;
    onZoomChange?: (zoom: number) => void;
  }

  let {
    ipc,
    session,
    findBarOpen,
    bookmarksDrawerOpen,
    onUnlock,
    onCancelUnlock,
    onCloseFindBar,
    onCloseBookmarksDrawer,
    onError,
    onZoomChange,
  }: Props = $props();

  const docId = $derived(session.docId);
  const path = $derived(session.path);
  const title = $derived(session.title);
  const pages = $derived(session.pages);
  const pagesVersion = $derived(session.pagesVersion);
  const bookmarks = $derived(session.bookmarks);
  const annotations = $derived(session.annotations);
  const textEdits = $derived(session.textEdits);
  const images = $derived(session.images);
  const formFields = $derived(session.formFields);
  const locked = $derived(session.locked);
  const incorrectPassword = $derived(session.incorrectPassword);
  const passwordAttemptSeq = $derived(session.passwordAttemptSeq);
  const annotationStripOpen = $derived(session.annotationStripOpen);
  const pageManagerOpen = $derived(session.pageManagerOpen);
  const pageOperationBusy = $derived(session.pageOperationBusy);

  function onOpenAnnotationStrip() {
    session.annotationStripOpen = true;
  }
  function onCloseAnnotationStrip() {
    session.annotationStripOpen = false;
  }
  function onClosePageManager() {
    session.pageManagerOpen = false;
  }
  function onBookmarksChange(next: PdfBookmarkItem[]) {
    session.setBookmarks(next);
  }
  function onAnnotationsChange(next: PdfAnnotation[]) {
    session.setAnnotations(next);
  }
  function onTextEdit(edit: PdfTextEdit) {
    return session.editText(edit);
  }
  function onImagesChange(next: PdfImagePlacement[]) {
    session.setImages(next);
  }
  function onFormFieldsChange(next: PdfFormFieldInfo[]) {
    session.setFormFields(next);
  }
  function onRotatePages(selectedIndices: number[], deltaDegrees: number) {
    return session.rotatePages(selectedIndices, deltaDegrees);
  }
  function onMovePages(selectedIndices: number[], direction: "up" | "down") {
    return session.movePages(selectedIndices, direction);
  }
  function onReorderPage(fromIndex: number, toIndex: number) {
    return session.reorderPage(fromIndex, toIndex);
  }
  function onDeletePages(selectedIndices: number[]) {
    return session.deletePages(selectedIndices);
  }
  function onInsertBlankPage(afterIndex: number | null) {
    return session.insertBlankPage(afterIndex);
  }
  function onMergePdf(afterIndex: number | null) {
    return session.mergePdf(afterIndex);
  }
  function onExtractPages(selectedIndices: number[]) {
    return session.extractPages(selectedIndices);
  }

  let scrollContainer = $state<HTMLDivElement | null>(null);
  let findBarRef = $state<FindReplaceBar | null>(null);
  let bookmarksDrawerRef = $state<BookmarksDrawer | null>(null);
  let passwordInputEl = $state<HTMLInputElement | null>(null);
  let passwordValue = $state("");
  let unlocking = $state(false);

  let zoom = $state(100);
  let renderDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  let scrollTop = $state(0);
  let viewportHeight = $state(0);
  let viewportWidth = $state(0);
  let renderRevision = $state(0);

  let searchQuery = $state("");
  let caseSensitive = $state(false);
  let searchMatches = $state<PdfSearchMatch[]>([]);
  let activeMatchIndex = $state(0);
  let searchRequestSeq = 0;
  let lastShownSearch = "";

  let activeTool = $state<PdfAnnotationTool>("select");
  let activeHighlightColor = $state<string>(DEFAULT_HIGHLIGHT_COLOR);
  let activeBrushColor = $state<string>(DEFAULT_HIGHLIGHT_COLOR);
  let activeBrushWidth = $state<number>(DEFAULT_HIGHLIGHT_BRUSH_WIDTH);
  let activeBrushOpacity = $state<number>(HIGHLIGHT_BRUSH_OPACITY);
  let activeInkColor = $state<string>(DEFAULT_INK_COLOR);
  let activeInkWidth = $state<number>(DEFAULT_INK_STROKE_WIDTH);
  const isFreehandTool = $derived(
    activeTool === "ink" || activeTool === "highlightBrush",
  );
  const suppressAnnotationClicks = $derived(activeTool !== "select");
  let pendingSelection = $state<PdfTextSelectionResult | null>(null);
  let selectedAnnotationId = $state<string | null>(null);
  let textDraft = $state("");
  let lastDraftAnnotationId: string | null = null;
  let lastDraftAnnotationNote = "";
  let suppressNextPageClick = false;
  let noteTextareaEl = $state<HTMLTextAreaElement | null>(null);
  let textBoxTextareaEl = $state<HTMLTextAreaElement | null>(null);
  let textRevision = $state(0);

  let textBoxDrag = $state<{
    id: string;
    mode: "move" | "resize";
    pageEl: HTMLElement;
    startX: number;
    startY: number;
    originRect: PdfNormalizedRect;
    currentRect: PdfNormalizedRect;
  } | null>(null);

  let drawingInk = $state<{
    pageIndex: number;
    pageEl: HTMLElement;
    points: PdfNormalizedPoint[];
    straightLine: boolean;
  } | null>(null);

  let textBlockRevision = $state(0);
  let editingTextBlock = $state<PdfTextBlock | null>(null);
  let editingTextDraft = $state("");
  let editingTextInputEl = $state<HTMLInputElement | null>(null);

  let selectedImageId = $state<string | null>(null);
  let imageDrag = $state<{
    id: string;
    mode: "move" | "resize";
    pageEl: HTMLElement;
    startX: number;
    startY: number;
    originRect: PdfNormalizedRect;
    currentRect: PdfNormalizedRect;
  } | null>(null);

  let formTextDrafts = $state<Record<string, string>>({});
  /** The values the drafts started from. A draft that differs has text not committed yet. */
  let committedFormTexts: Record<string, string> = {};

  let activeWindowDragCleanup: (() => void) | null = null;

  const pageCache = new BoundedPageCache();
  const inFlightRenders = new Set<string>();
  const pageTextCache = new Map<number, PdfTextSpan[]>();
  const inFlightText = new Set<string>();
  const pageTextBlockCache = new Map<number, PdfTextBlock[]>();
  const inFlightTextBlocks = new Set<string>();
  let initialViewportDispatched = false;
  let lastDocId: string | null = null;
  let lastPagesVersion = 0;
  let lastLockedPath: string | null = null;

  function setBoundedPageMap<T>(map: Map<number, T>, pageIndex: number, value: T) {
    map.delete(pageIndex);
    map.set(pageIndex, value);
    while (map.size > MAX_CACHED_TEXT_PAGES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function detachImageOnUnmount(img: HTMLImageElement) {
    return () => {
      img.removeAttribute("src");
    };
  }

  const docLayout = $derived(computePageLayout(pages, zoom));
  const currentPageNumber = $derived(
    pages.length === 0
      ? 0
      : (scrollTopToBookmarkLocation(docLayout.layouts, pages, scrollTop)
          ?.pageIndex ?? 0) + 1,
  );
  const stageWidth = $derived(
    computeStageWidth(docLayout.maxPageWidth, viewportWidth),
  );
  const viewportOverscan = $derived(zoom >= 175 ? 1 : 2);

  const visibleRange = $derived(
    computeVisiblePageRange(
      docLayout.layouts,
      scrollTop,
      viewportHeight,
      viewportOverscan,
    ),
  );

  const visibleLayouts = $derived<PdfPageLayout[]>(
    visibleRange.endIndex >= visibleRange.startIndex
      ? docLayout.layouts.slice(visibleRange.startIndex, visibleRange.endIndex + 1)
      : [],
  );

  const clampedMatchIndex = $derived(
    searchMatches.length === 0 ? 0 : activeMatchIndex % searchMatches.length,
  );

  const matchesByPage = $derived.by(() => {
    const map = new Map<number, PdfSearchMatch[]>();
    if (!findBarOpen) return map;
    for (const match of searchMatches) {
      let bucket = map.get(match.pageIndex);
      if (!bucket) {
        bucket = [];
        map.set(match.pageIndex, bucket);
      }
      bucket.push(match);
    }
    return map;
  });

  const annotationsByPage = $derived.by(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const annot of annotations) {
      let bucket = map.get(annot.pageIndex);
      if (!bucket) {
        bucket = [];
        map.set(annot.pageIndex, bucket);
      }
      bucket.push(annot);
    }
    return map;
  });

  const selectedAnnotation = $derived(
    selectedAnnotationId
      ? (annotations.find((a) => a.id === selectedAnnotationId) ?? null)
      : null,
  );
  const selectedAnnotationIsBrush = $derived(
    selectedAnnotation ? isHighlightBrushAnnotation(selectedAnnotation) : false,
  );
  const selectedStrokePalette = $derived(
    selectedAnnotationIsBrush ? HIGHLIGHT_PALETTE : INK_PALETTE,
  );
  const selectedStrokeOptions = $derived(
    selectedAnnotationIsBrush
      ? HIGHLIGHT_BRUSH_THICKNESS_OPTIONS
      : INK_THICKNESS_OPTIONS,
  );
  const selectedDefaultStrokeWidth = $derived(
    selectedAnnotationIsBrush
      ? DEFAULT_HIGHLIGHT_BRUSH_WIDTH
      : DEFAULT_INK_STROKE_WIDTH,
  );
  const selectedTextBoxAnnotation = $derived(
    selectedAnnotation && selectedAnnotation.kind === "textBox"
      ? selectedAnnotation
      : null,
  );
  const editTextNoBlocks = $derived.by(() => {
    void textBlockRevision;
    if (activeTool !== "editText" || visibleLayouts.length === 0) return false;
    const allLoaded = visibleLayouts.every((l) =>
      pageTextBlockCache.has(l.pageIndex),
    );
    if (!allLoaded) return false;
    return visibleLayouts.every(
      (l) => (pageTextBlockCache.get(l.pageIndex)?.length ?? 0) === 0,
    );
  });

  const imagesByPage = $derived.by(() => {
    const map = new Map<number, PdfImagePlacement[]>();
    for (const img of images) {
      let bucket = map.get(img.pageIndex);
      if (!bucket) {
        bucket = [];
        map.set(img.pageIndex, bucket);
      }
      bucket.push(img);
    }
    return map;
  });

  const formFieldsByPage = $derived.by(() => {
    const map = new Map<number, PdfFormFieldInfo[]>();
    for (const field of formFields) {
      let bucket = map.get(field.pageIndex);
      if (!bucket) {
        bucket = [];
        map.set(field.pageIndex, bucket);
      }
      bucket.push(field);
    }
    return map;
  });

  const renderedVisiblePages = $derived.by(() => {
    void renderRevision;
    void textRevision;
    void textBlockRevision;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    return visibleLayouts.map((layout) => {
      const targetPixelWidth = computeHiDpiPixelWidth(layout.width, dpr);
      return {
        layout,
        rendered: pageCache.getBestForPage(layout.pageIndex, targetPixelWidth),
        matches: matchesByPage.get(layout.pageIndex) ?? [],
        textSpans: pageTextCache.get(layout.pageIndex) ?? [],
        textBlocks: pageTextBlockCache.get(layout.pageIndex) ?? [],
        pageAnnotations: annotationsByPage.get(layout.pageIndex) ?? [],
        pageImages: imagesByPage.get(layout.pageIndex) ?? [],
        pageFormFields: formFieldsByPage.get(layout.pageIndex) ?? [],
      };
    });
  });

  function applyZoom(
    nextZoomRaw: number,
    anchor?: { cursorX: number; cursorY: number },
  ) {
    const prevZoom = zoom;
    const nextZoom = clampPdfZoom(nextZoomRaw);
    const prevLayout = docLayout;
    const container = scrollContainer;
    const currentViewportWidth = container?.clientWidth ?? viewportWidth;
    const currentScrollLeft = container?.scrollLeft ?? 0;
    const currentScrollTop = container?.scrollTop ?? scrollTop;

    const effectiveAnchor =
      anchor ??
      (container
        ? {
            cursorX: currentViewportWidth / 2,
            cursorY: (container.clientHeight || viewportHeight) / 2,
          }
        : undefined);

    // Flush the resized inner stage DOM synchronously before updating scroll offsets
    // so WebView2 does not clamp scrollLeft/scrollTop against pre-zoom dimensions.
    flushSync(() => {
      zoom = nextZoom;
    });

    if (effectiveAnchor && container && nextZoom !== prevZoom) {
      const nextLayout = computePageLayout(pages, nextZoom);
      const nextScroll = computeCursorCenteredScroll({
        prevLayout,
        nextLayout,
        viewportWidth: currentViewportWidth,
        scrollLeft: currentScrollLeft,
        scrollTop: currentScrollTop,
        cursorX: effectiveAnchor.cursorX,
        cursorY: effectiveAnchor.cursorY,
      });
      container.scrollLeft = nextScroll.scrollLeft;
      container.scrollTop = nextScroll.scrollTop;
      scrollTop = nextScroll.scrollTop;
    }
  }

  export function zoomIn() {
    if (locked) return;
    applyZoom(zoom + 15);
  }

  export function zoomOut() {
    if (locked) return;
    applyZoom(zoom - 15);
  }

  export function resetZoom() {
    if (locked) return;
    const width = scrollContainer?.clientWidth ?? viewportWidth;
    const fitZoom = computeFitWidthZoom(pages, width);
    applyZoom(fitZoom);
  }

  export function setZoom(percent: number) {
    if (locked) return;
    applyZoom(percent);
  }

  $effect(() => {
    onZoomChange?.(zoom);
  });

  export function focusFind() {
    findBarRef?.focusFind();
  }

  /**
   * Hands everything the user is typing to the session right away, so that a caller about to show
   * another Document does not have to wait. Resolves once the open document has it too.
   */
  export async function commitPendingEdits(): Promise<void> {
    const editedSession = session;
    bookmarksDrawerRef?.commitPendingRename();
    bookmarksDrawerRef?.commitPendingNoteEdit();
    commitAnnotationText();
    commitAllFormTextDrafts();
    void commitTextBlockEdit();
    await editedSession.changesApplied();
  }

  function handleWheel(event: WheelEvent) {
    if (locked || (!event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    let delta = Math.round(-event.deltaY * 0.12);
    if (delta === 0) {
      delta = event.deltaY < 0 ? 1 : -1;
    }
    const container = scrollContainer;
    if (container) {
      const rect = container.getBoundingClientRect();
      applyZoom(zoom + delta, {
        cursorX: event.clientX - rect.left,
        cursorY: event.clientY - rect.top,
      });
    } else {
      applyZoom(zoom + delta);
    }
  }

  function handleScroll() {
    if (!scrollContainer) return;
    scrollTop = scrollContainer.scrollTop;
    viewportHeight = scrollContainer.clientHeight;
    viewportWidth = scrollContainer.clientWidth;
  }

  function handleNavigateBookmark(bookmark: PdfBookmarkItem) {
    if (!scrollContainer) return;
    const targetTop = bookmarkDestinationToScrollTop(
      docLayout.layouts,
      pages,
      bookmark.pageIndex,
      bookmark.yPt,
    );
    if (targetTop === null) return;
    scrollContainer.scrollTop = targetTop;
    scrollTop = targetTop;
  }

  function handleGoToPage(pageNumber: number) {
    if (!scrollContainer || pages.length === 0) return;
    const targetIndex = Math.max(0, Math.min(pages.length - 1, pageNumber - 1));
    const layout = docLayout.layouts[targetIndex];
    if (!layout) return;
    const targetTop = Math.max(0, Math.round(layout.top - 16));
    scrollContainer.scrollTop = targetTop;
    scrollTop = targetTop;
  }

  function handleAddBookmark() {
    const currentTop = scrollContainer?.scrollTop ?? scrollTop;
    const location = scrollTopToBookmarkLocation(
      docLayout.layouts,
      pages,
      currentTop,
    );
    if (!location) return;

    const newBookmark: PdfBookmarkItem = {
      id: nextUniqueBookmarkId(bookmarks),
      title: `Page ${location.pageIndex + 1}`,
      pageIndex: location.pageIndex,
      yPt: location.yPt,
      children: [],
    };
    onBookmarksChange(addBookmarkToTree(bookmarks, newBookmark));
  }

  function handleRenameBookmark(id: string, nextTitle: string) {
    const next = renameBookmarkInTree(bookmarks, id, nextTitle);
    if (next !== bookmarks) {
      onBookmarksChange(next);
    }
  }

  function handleReorderBookmark(id: string, direction: "up" | "down") {
    const next = reorderBookmarkInTree(bookmarks, id, direction);
    if (next !== bookmarks) {
      onBookmarksChange(next);
    }
  }

  function handleDeleteBookmark(id: string) {
    const next = deleteBookmarkInTree(bookmarks, id);
    if (next !== bookmarks) {
      onBookmarksChange(next);
    }
  }

  function clearDomSelection() {
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
    pendingSelection = null;
  }

  function resolveCurrentSelection(): PdfTextSelectionResult | null {
    if (pendingSelection) return pendingSelection;
    const selection =
      typeof window !== "undefined" ? window.getSelection() : null;
    return extractSelectionFromPdfPages(
      selection,
      scrollContainer,
      pageTextCache,
    );
  }

  function prepareForToolSwitch() {
    commitAnnotationText();
    void commitTextBlockEdit();
    pendingSelection = null;
    selectedAnnotationId = null;
    selectedImageId = null;
  }

  function createTextAnnotation(
    selection: PdfTextSelectionResult,
    kind: "highlight" | "underline" | "strikethrough",
    colorOverride?: string,
    fromMouseUp = false,
  ) {
    const color =
      colorOverride ??
      (kind === "highlight"
        ? activeHighlightColor
        : kind === "underline"
          ? DEFAULT_UNDERLINE_COLOR
          : DEFAULT_STRIKETHROUGH_COLOR);
    const id = nextUniqueAnnotationId(annotations);
    const created: PdfAnnotation = {
      id,
      kind,
      pageIndex: selection.pageIndex,
      rects: selection.rects.map((r) => ({ ...r })),
      color,
      quotedText: selection.quotedText,
      note: "",
      ...(selection.textRotation !== 0 ? { textRotation: selection.textRotation } : {}),
    };
    onAnnotationsChange([...annotations, created]);
    clearDomSelection();
    selectedAnnotationId = id;
    textDraft = "";
    lastDraftAnnotationId = id;
    lastDraftAnnotationNote = "";
    if (fromMouseUp) {
      suppressNextPageClick = true;
      setTimeout(() => {
        suppressNextPageClick = false;
      }, 0);
    }
  }

  function handleSelectHighlight(colorHex?: string) {
    if (colorHex) {
      activeHighlightColor = colorHex;
    }
    const sel = resolveCurrentSelection();
    if (sel) {
      createTextAnnotation(sel, "highlight", activeHighlightColor);
      return;
    }
    prepareForToolSwitch();
    activeTool = activeTool === "highlight" ? "select" : "highlight";
  }

  function handleSelectHighlightColor(colorHex: string) {
    activeHighlightColor = colorHex;
    const sel = resolveCurrentSelection();
    if (sel) {
      createTextAnnotation(sel, "highlight", colorHex);
      return;
    }
    if (selectedAnnotation && isTextMarkupKind(selectedAnnotation.kind)) {
      handleRecolorAnnotation(selectedAnnotation.id, colorHex);
      return;
    }
    prepareForToolSwitch();
    activeTool = "highlight";
  }

  function handleSelectUnderline() {
    const sel = resolveCurrentSelection();
    if (sel) {
      createTextAnnotation(sel, "underline");
      return;
    }
    prepareForToolSwitch();
    activeTool = activeTool === "underline" ? "select" : "underline";
  }

  function handleSelectStrikethrough() {
    const sel = resolveCurrentSelection();
    if (sel) {
      createTextAnnotation(sel, "strikethrough");
      return;
    }
    prepareForToolSwitch();
    activeTool = activeTool === "strikethrough" ? "select" : "strikethrough";
  }

  function handleTogglePinNote() {
    prepareForToolSwitch();
    activeTool = activeTool === "note" ? "select" : "note";
  }

  function handleToggleTextBox() {
    prepareForToolSwitch();
    activeTool = activeTool === "textBox" ? "select" : "textBox";
  }

  function handleSelectPointer() {
    commitAnnotationText();
    void commitTextBlockEdit();
    pendingSelection = null;
    activeTool = "select";
  }

  function handleToggleHighlightBrush() {
    prepareForToolSwitch();
    activeTool = activeTool === "highlightBrush" ? "select" : "highlightBrush";
  }

  function handleSelectBrushColor(colorHex: string) {
    activeBrushColor = colorHex;
  }

  function handleSelectBrushWidth(widthPt: number) {
    activeBrushWidth = widthPt;
  }

  function handleSelectBrushOpacity(opacity: number) {
    activeBrushOpacity = clampHighlightBrushOpacity(opacity);
  }

  function handleToggleInk() {
    prepareForToolSwitch();
    activeTool = activeTool === "ink" ? "select" : "ink";
  }

  function handleToggleEditText() {
    prepareForToolSwitch();
    activeTool = activeTool === "editText" ? "select" : "editText";
  }

  async function startEditingTextBlock(block: PdfTextBlock) {
    const targetPageIndex = block.pageIndex;
    const targetObjectIndex = block.objectIndex;
    if (
      editingTextBlock &&
      editingTextBlock.pageIndex === targetPageIndex &&
      editingTextBlock.objectIndex === targetObjectIndex
    ) {
      return;
    }
    const pageSpecs = session.pageSpecs;
    void commitTextBlockEdit();
    // Wait for the reactive pagesVersion flush of any change still being applied, so that it
    // does not close the text block while the user types in it.
    await session.changesApplied();
    await tick();
    if (activeTool !== "editText" || session.pageSpecs !== pageSpecs) return;
    const existingEdit = textEdits.find(
      (e) =>
        e.pageIndex === targetPageIndex && e.objectIndex === targetObjectIndex,
    );
    const resolvedBlock: PdfTextBlock = existingEdit
      ? { ...block, text: existingEdit.text }
      : block;
    editingTextBlock = resolvedBlock;
    editingTextDraft = resolvedBlock.text;
    await tick();
    editingTextInputEl?.focus();
    editingTextInputEl?.select();
  }

  async function commitTextBlockEdit(): Promise<void> {
    const current = editingTextBlock;
    if (!current) return;
    const { pageSpecs } = session;
    const text = editingTextDraft;
    editingTextBlock = null;
    if (text === current.text) return;
    const isApplied = await onTextEdit({
      pageIndex: current.pageIndex,
      objectIndex: current.objectIndex,
      text,
      originalText: current.text,
    });
    if (!isApplied && !editingTextBlock && session.pageSpecs === pageSpecs) {
      // Let the user try again instead of losing what they typed.
      editingTextBlock = current;
      editingTextDraft = text;
    }
  }

  function cancelTextBlockEdit() {
    editingTextBlock = null;
    editingTextDraft = "";
  }

  async function handleInsertImage() {
    if (locked || !docId) return;
    const targetDocId = docId;
    commitAnnotationText();
    await commitTextBlockEdit();
    try {
      const imagePath = await ipc.pickOpenImagePath();
      if (!imagePath || docId !== targetDocId) return;
      const dataUrl = await ipc.readImageAsDataUrl(imagePath);
      if (docId !== targetDocId) return;
      const currentTop = scrollContainer?.scrollTop ?? scrollTop;
      const viewportLoc = scrollTopToBookmarkLocation(
        docLayout.layouts,
        pages,
        currentTop,
      );
      const targetPageIndex =
        viewportLoc?.pageIndex ?? visibleLayouts[0]?.pageIndex ?? 0;
      const rect = clampImageRect({
        left: 0.36,
        top: 0.38,
        width: DEFAULT_IMAGE_WIDTH_NORM,
        height: DEFAULT_IMAGE_HEIGHT_NORM,
      });
      const id = nextUniqueImageId(images);
      const created: PdfImagePlacement = {
        id,
        pageIndex: targetPageIndex,
        rect,
        imageDataUrl: dataUrl,
      };
      onImagesChange([...images, created]);
      activeTool = "select";
      selectedAnnotationId = null;
      selectedImageId = id;
      onOpenAnnotationStrip();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  function effectiveImageRect(img: PdfImagePlacement): PdfNormalizedRect {
    if (imageDrag && imageDrag.id === img.id) {
      return imageDrag.currentRect;
    }
    return img.rect;
  }

  function startImageDrag(
    event: MouseEvent,
    img: PdfImagePlacement,
    mode: "move" | "resize",
  ) {
    if (event.button !== 0) return;
    const handleEl = event.currentTarget as HTMLElement | null;
    const pageEl = handleEl?.closest<HTMLElement>('[data-testid="pdf-page"]');
    if (!pageEl) return;

    event.stopPropagation();
    event.preventDefault();
    commitAnnotationText();
    commitTextBlockEdit();
    onOpenAnnotationStrip();
    selectedAnnotationId = null;
    selectedImageId = img.id;

    const originRect = { ...img.rect };
    imageDrag = {
      id: img.id,
      mode,
      pageEl,
      startX: event.clientX,
      startY: event.clientY,
      originRect,
      currentRect: { ...originRect },
    };

    startWindowDrag(
      (moveEvent) => {
        if (!imageDrag) return;
        const pageRect = imageDrag.pageEl.getBoundingClientRect();
        if (pageRect.width <= 0 || pageRect.height <= 0) return;
        const dx = (moveEvent.clientX - imageDrag.startX) / pageRect.width;
        const dy = (moveEvent.clientY - imageDrag.startY) / pageRect.height;
        const nextRect =
          imageDrag.mode === "move"
            ? clampImageRect({
                left: imageDrag.originRect.left + dx,
                top: imageDrag.originRect.top + dy,
                width: imageDrag.originRect.width,
                height: imageDrag.originRect.height,
              })
            : clampImageResizeRect(
                imageDrag.originRect,
                imageDrag.originRect.width + dx,
                imageDrag.originRect.height + dy,
              );
        imageDrag = { ...imageDrag, currentRect: nextRect };
      },
      () => {
        const finished = imageDrag;
        imageDrag = null;
        if (!finished) return;
        onImagesChange(
          images.map((item) =>
            item.id === finished.id
              ? { ...item, rect: finished.currentRect }
              : item,
          ),
        );
      },
    );
  }

  function handleDeleteImage(id: string) {
    if (!images.some((item) => item.id === id)) return;
    if (selectedImageId === id) {
      selectedImageId = null;
    }
    onImagesChange(images.filter((item) => item.id !== id));
  }

  function commitFormTextField(field: PdfFormFieldInfo) {
    const draft = formTextDrafts[field.id];
    if (draft === undefined || draft === field.value) return;
    onFormFieldsChange(
      formFields.map((f) => (f.id === field.id ? { ...f, value: draft } : f)),
    );
  }

  function commitAllFormTextDrafts() {
    let changed = false;
    const next = formFields.map((f) => {
      if (f.kind !== "text") return f;
      const draft = formTextDrafts[f.id];
      if (draft !== undefined && draft !== f.value) {
        changed = true;
        return { ...f, value: draft };
      }
      return f;
    });
    if (changed) {
      onFormFieldsChange(next);
    }
  }

  function handleToggleFormCheckbox(field: PdfFormFieldInfo, checked: boolean) {
    if (field.readOnly || field.checked === checked) return;
    onFormFieldsChange(
      formFields.map((f) => (f.id === field.id ? { ...f, checked } : f)),
    );
  }

  function handleSelectFormRadio(field: PdfFormFieldInfo) {
    if (field.readOnly || field.checked) return;
    onFormFieldsChange(
      formFields.map((f) =>
        f.kind === "radio" && f.name === field.name
          ? { ...f, checked: f.id === field.id }
          : f,
      ),
    );
  }

  function handleSelectFormOption(field: PdfFormFieldInfo, value: string) {
    if (field.readOnly || field.value === value) return;
    onFormFieldsChange(
      formFields.map((f) => (f.id === field.id ? { ...f, value } : f)),
    );
  }

  function handleSelectInkColor(colorHex: string) {
    activeInkColor = colorHex;
  }

  function handleSelectInkWidth(widthPt: number) {
    activeInkWidth = widthPt;
  }

  function handleUpdateInkOpacity(id: string, opacity: number) {
    commitAnnotationText();
    const existing = annotations.find((a) => a.id === id);
    if (!existing || existing.kind !== "ink") return;
    onAnnotationsChange(
      annotations.map((a) =>
        a.id === id ? { ...a, opacity: clampHighlightBrushOpacity(opacity) } : a,
      ),
    );
  }

  function handleUpdateInkWidth(id: string, widthPt: number) {
    commitAnnotationText();
    const existing = annotations.find((a) => a.id === id);
    if (!existing || existing.kind !== "ink") return;
    if (Math.abs((existing.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) - widthPt) < 0.01) {
      return;
    }
    onAnnotationsChange(
      annotations.map((a) => (a.id === id ? { ...a, strokeWidth: widthPt } : a)),
    );
  }

  function handleUpdateTextBoxFontSize(id: string, fontSizePt: number) {
    commitAnnotationText();
    const existing = annotations.find((a) => a.id === id);
    if (!existing || existing.kind !== "textBox") return;
    if (Math.abs((existing.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE) - fontSizePt) < 0.01) {
      return;
    }
    onAnnotationsChange(
      annotations.map((a) =>
        a.id === id ? { ...a, fontSize: fontSizePt } : a,
      ),
    );
  }

  function handleCloseStrip() {
    commitAnnotationText();
    commitTextBlockEdit();
    activeWindowDragCleanup?.();
    activeWindowDragCleanup = null;
    textBoxDrag = null;
    imageDrag = null;
    drawingInk = null;
    activeTool = "select";
    pendingSelection = null;
    selectedAnnotationId = null;
    selectedImageId = null;
    onCloseAnnotationStrip();
  }

  function startWindowDrag(
    onMove: (event: MouseEvent) => void,
    onUp: () => void,
  ) {
    activeWindowDragCleanup?.();
    const handleUp = () => {
      cleanup();
      onUp();
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", handleUp);
      if (activeWindowDragCleanup === cleanup) {
        activeWindowDragCleanup = null;
      }
    };
    activeWindowDragCleanup = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", handleUp);
  }

  function pageScale(layout: PdfPageLayout): number {
    return layout.width / (pages[layout.pageIndex]?.widthPt || 612);
  }

  function textBoxFontSizePx(annot: PdfAnnotation, layout: PdfPageLayout): number {
    const pt = annot.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE;
    return Math.max(10, Math.round(pt * pageScale(layout)));
  }

  function handlePageMouseUp() {
    if (locked || !docId) return;
    if (
      activeTool === "note" ||
      activeTool === "textBox" ||
      isFreehandTool ||
      activeTool === "editText" ||
      textBoxDrag !== null ||
      imageDrag !== null ||
      drawingInk !== null
    ) {
      return;
    }
    const selection =
      typeof window !== "undefined" ? window.getSelection() : null;
    const extracted = extractSelectionFromPdfPages(
      selection,
      scrollContainer,
      pageTextCache,
    );
    if (!extracted) {
      pendingSelection = null;
      return;
    }
    onOpenAnnotationStrip();
    if (
      activeTool === "highlight" ||
      activeTool === "underline" ||
      activeTool === "strikethrough"
    ) {
      createTextAnnotation(extracted, activeTool, undefined, true);
    } else {
      pendingSelection = extracted;
    }
  }

  function clientToNormalizedPoint(
    clientX: number,
    clientY: number,
    pageEl: HTMLElement,
  ): PdfNormalizedPoint {
    const rect = pageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return { x: 0.5, y: 0.5 };
    }
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  }

  function handlePageMouseDown(event: MouseEvent, pageIndex: number) {
    if (locked || !docId || event.button !== 0) return;

    // Starting a new text selection drag in highlight/underline/strikethrough mode
    // dismisses any open popover so it never blocks dragging across lines below it.
    if (
      !isFreehandTool &&
      selectedAnnotationId !== null &&
      (activeTool === "highlight" ||
        activeTool === "underline" ||
        activeTool === "strikethrough")
    ) {
      clearAnnotationSelection();
    }

    // If dragging a text selection that might release outside scrollContainer,
    // capture the selection on window mouseup too.
    if (
      activeTool === "select" ||
      activeTool === "highlight" ||
      activeTool === "underline" ||
      activeTool === "strikethrough"
    ) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-testid="pdf-text-layer"]')) {
        const onWindowMouseUp = (upEvent: MouseEvent) => {
          window.removeEventListener("mouseup", onWindowMouseUp);
          const upTarget = upEvent.target as Node | null;
          if (!upTarget || !scrollContainer?.contains(upTarget)) {
            handlePageMouseUp();
          }
        };
        window.addEventListener("mouseup", onWindowMouseUp, { once: true });
      }
    }

    if (!isFreehandTool) return;
    const pageEl = event.currentTarget as HTMLElement | null;
    if (!pageEl) return;
    event.preventDefault();

    const brushMode = activeTool === "highlightBrush";
    const strokeColor = brushMode ? activeBrushColor : activeInkColor;
    const strokeWidth = brushMode ? activeBrushWidth : activeInkWidth;
    const strokeOpacity = brushMode ? activeBrushOpacity : undefined;

    const startPt = clientToNormalizedPoint(event.clientX, event.clientY, pageEl);
    drawingInk = {
      pageIndex,
      pageEl,
      points: [startPt],
      straightLine: event.shiftKey,
    };

    startWindowDrag(
      (moveEvent) => {
        if (!drawingInk) return;
        const pt = clientToNormalizedPoint(
          moveEvent.clientX,
          moveEvent.clientY,
          drawingInk.pageEl,
        );
        const pts = drawingInk.points;
        if (drawingInk.straightLine || moveEvent.shiftKey) {
          const origin = pts[0];
          const rect = drawingInk.pageEl.getBoundingClientRect();
          const snapped = snapStraightStrokePoint(
            origin,
            pt,
            rect.width,
            rect.height,
          );
          drawingInk = {
            ...drawingInk,
            points: [origin, snapped],
          };
          return;
        }
        const prev = pts[pts.length - 1];
        const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
        if (dist >= 0.002 || pts.length < 2) {
          drawingInk = {
            ...drawingInk,
            points: [...pts, pt],
          };
        }
      },
      () => {
        const finished = drawingInk;
        drawingInk = null;
        if (!finished || finished.points.length === 0) return;
        const strokes = [finished.points];
        const bounds = computeInkBounds(strokes);
        if (!bounds) return;
        const id = nextUniqueAnnotationId(annotations);
        const created: PdfAnnotation = {
          id,
          kind: "ink",
          pageIndex: finished.pageIndex,
          rects: [bounds],
          color: strokeColor,
          quotedText: "",
          note: "",
          inkStrokes: strokes,
          strokeWidth,
          ...(strokeOpacity !== undefined ? { opacity: strokeOpacity } : {}),
        };
        onAnnotationsChange([...annotations, created]);
      },
    );
  }

  function startTextBoxDrag(
    event: MouseEvent,
    annot: PdfAnnotation,
    mode: "move" | "resize",
  ) {
    if (event.button !== 0 || !annot.rects[0]) return;
    const handleEl = event.currentTarget as HTMLElement | null;
    const pageEl = handleEl?.closest<HTMLElement>('[data-testid="pdf-page"]');
    if (!pageEl) return;

    event.stopPropagation();
    event.preventDefault();
    commitAnnotationText();
    onOpenAnnotationStrip();
    if (selectedAnnotationId !== annot.id) {
      selectedAnnotationId = annot.id;
      textDraft = annot.note;
    }

    const originRect = { ...annot.rects[0] };
    textBoxDrag = {
      id: annot.id,
      mode,
      pageEl,
      startX: event.clientX,
      startY: event.clientY,
      originRect,
      currentRect: { ...originRect },
    };

    startWindowDrag(
      (moveEvent) => {
        if (!textBoxDrag) return;
        const pageRect = textBoxDrag.pageEl.getBoundingClientRect();
        if (pageRect.width <= 0 || pageRect.height <= 0) return;
        const dx = (moveEvent.clientX - textBoxDrag.startX) / pageRect.width;
        const dy = (moveEvent.clientY - textBoxDrag.startY) / pageRect.height;
        const nextRect =
          textBoxDrag.mode === "move"
            ? clampTextBoxRect({
                left: textBoxDrag.originRect.left + dx,
                top: textBoxDrag.originRect.top + dy,
                width: textBoxDrag.originRect.width,
                height: textBoxDrag.originRect.height,
              })
            : clampTextBoxResizeRect(
                textBoxDrag.originRect,
                textBoxDrag.originRect.width + dx,
                textBoxDrag.originRect.height + dy,
              );
        textBoxDrag = { ...textBoxDrag, currentRect: nextRect };
      },
      () => {
        const finished = textBoxDrag;
        textBoxDrag = null;
        if (!finished) return;
        onAnnotationsChange(
          annotations.map((a) =>
            a.id === finished.id ? { ...a, rects: [finished.currentRect] } : a,
          ),
        );
      },
    );
  }

  function effectiveTextBoxRect(annot: PdfAnnotation): PdfNormalizedRect | null {
    if (textBoxDrag && textBoxDrag.id === annot.id) {
      return textBoxDrag.currentRect;
    }
    return annot.rects[0] ?? null;
  }

  function handleBackdropClick(event: MouseEvent) {
    if (locked || !docId) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-testid="pdf-page"]')) return;
    if (selectedAnnotationId !== null) {
      clearAnnotationSelection();
    }
    if (selectedImageId !== null) {
      selectedImageId = null;
    }
    if (editingTextBlock !== null) {
      void commitTextBlockEdit();
    }
  }

  function handlePageClick(event: MouseEvent, pageIndex: number) {
    if (locked || !docId) return;
    if (suppressNextPageClick) {
      suppressNextPageClick = false;
      return;
    }
    if (
      activeTool === "select" ||
      activeTool === "highlight" ||
      activeTool === "underline" ||
      activeTool === "strikethrough"
    ) {
      if (selectedAnnotationId !== null) {
        clearAnnotationSelection();
      }
      if (selectedImageId !== null) {
        selectedImageId = null;
      }
      return;
    }
    if (activeTool === "editText") {
      if (editingTextBlock !== null) {
        void commitTextBlockEdit();
      }
      return;
    }
    if (activeTool !== "note" && activeTool !== "textBox") return;
    const pageEl = event.currentTarget as HTMLElement | null;
    if (!pageEl) return;
    const pt = clientToNormalizedPoint(event.clientX, event.clientY, pageEl);

    if (activeTool === "textBox") {
      const boxRect = clampTextBoxRect({
        left: pt.x,
        top: pt.y,
        width: DEFAULT_TEXT_BOX_WIDTH_NORM,
        height: DEFAULT_TEXT_BOX_HEIGHT_NORM,
      });
      const id = nextUniqueAnnotationId(annotations);
      const created: PdfAnnotation = {
        id,
        kind: "textBox",
        pageIndex,
        rects: [boxRect],
        color: DEFAULT_TEXT_BOX_COLOR,
        quotedText: "",
        note: "",
        fontSize: DEFAULT_TEXT_BOX_FONT_SIZE,
      };
      onAnnotationsChange([...annotations, created]);
      activeTool = "select";
      selectAnnotation(created, true);
      return;
    }

    const normX = Math.max(0.02, Math.min(1 - NOTE_PIN_SIZE_NORM - 0.02, pt.x));
    const normY = Math.max(0.02, Math.min(1 - NOTE_PIN_SIZE_NORM - 0.02, pt.y));

    const id = nextUniqueAnnotationId(annotations);
    const created: PdfAnnotation = {
      id,
      kind: "note",
      pageIndex,
      rects: [
        {
          left: normX,
          top: normY,
          width: NOTE_PIN_SIZE_NORM,
          height: NOTE_PIN_SIZE_NORM,
        },
      ],
      color: DEFAULT_NOTE_COLOR,
      quotedText: "",
      note: "",
    };
    onAnnotationsChange([...annotations, created]);
    activeTool = "select";
    selectAnnotation(created, true);
  }

  function selectAnnotation(annot: PdfAnnotation, focusTextarea = false) {
    commitAnnotationText();
    onOpenAnnotationStrip();
    selectedAnnotationId = annot.id;
    textDraft = annot.note;
    lastDraftAnnotationId = annot.id;
    lastDraftAnnotationNote = annot.note;
    if (focusTextarea) {
      void tick().then(() => {
        if (annot.kind === "textBox") {
          textBoxTextareaEl?.focus();
        } else {
          noteTextareaEl?.focus();
        }
      });
    }
  }

  function commitAnnotationText() {
    if (!selectedAnnotationId) return;
    const current = annotations.find((a) => a.id === selectedAnnotationId);
    if (!current) return;
    if (
      current.kind !== "highlight" &&
      current.kind !== "note" &&
      current.kind !== "textBox"
    ) {
      return;
    }
    if (textDraft === current.note) return;
    const nextText = textDraft;
    lastDraftAnnotationId = current.id;
    lastDraftAnnotationNote = nextText;
    onAnnotationsChange(
      annotations.map((a) =>
        a.id === current.id ? { ...a, note: nextText } : a,
      ),
    );
  }

  function clearAnnotationSelection() {
    commitAnnotationText();
    selectedAnnotationId = null;
    lastDraftAnnotationId = null;
    lastDraftAnnotationNote = "";
  }

  function handleRecolorAnnotation(id: string, colorHex: string) {
    commitAnnotationText();
    const existing = annotations.find((a) => a.id === id);
    if (!existing || sameHexColor(existing.color, colorHex)) {
      return;
    }
    onAnnotationsChange(
      annotations.map((a) => (a.id === id ? { ...a, color: colorHex } : a)),
    );
  }

  function handleViewerKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || locked || !docId || pageManagerOpen) return;
    const target = event.target as HTMLElement | null;
    const isInput =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      Boolean(target?.isContentEditable);

    if (event.key === "Escape") {
      if (editingTextBlock !== null) {
        event.preventDefault();
        cancelTextBlockEdit();
        return;
      }
      if (selectedAnnotationId !== null) {
        event.preventDefault();
        clearAnnotationSelection();
        return;
      }
      if (selectedImageId !== null) {
        event.preventDefault();
        selectedImageId = null;
        return;
      }
      if (activeTool !== "select") {
        event.preventDefault();
        handleSelectPointer();
        return;
      }
      return;
    }

    if ((event.key === "Delete" || event.key === "Backspace") && !isInput) {
      if (selectedAnnotationId !== null) {
        event.preventDefault();
        handleDeleteAnnotation(selectedAnnotationId);
        return;
      }
      if (selectedImageId !== null) {
        event.preventDefault();
        handleDeleteImage(selectedImageId);
      }
    }
  }

  function handleUpdateAnnotationNote(id: string, nextNote: string) {
    const existing = annotations.find((a) => a.id === id);
    if (!existing || existing.note === nextNote) return;
    onAnnotationsChange(
      annotations.map((a) => (a.id === id ? { ...a, note: nextNote } : a)),
    );
    if (selectedAnnotationId === id) {
      textDraft = nextNote;
    }
  }

  function handleDeleteAnnotation(id: string) {
    if (!annotations.some((a) => a.id === id)) return;
    if (selectedAnnotationId === id) {
      selectedAnnotationId = null;
      textDraft = "";
    }
    onAnnotationsChange(annotations.filter((a) => a.id !== id));
  }

  function handleNavigateAnnotation(annot: PdfAnnotation) {
    if (scrollContainer) {
      const targetTop = annotationScrollTop(docLayout.layouts, annot);
      if (targetTop !== null) {
        scrollContainer.scrollTop = targetTop;
        scrollTop = targetTop;
      }
    }
    selectAnnotation(annot, false);
  }

  function scrollToMatch(match: PdfSearchMatch | undefined) {
    if (!match || !scrollContainer) return;
    const pageLayout = docLayout.layouts[match.pageIndex];
    if (!pageLayout) return;
    const firstRect = match.rects[0];
    const rectTopOffset = firstRect ? firstRect.top * pageLayout.height : 0;
    const targetTop = Math.max(0, Math.round(pageLayout.top + rectTopOffset - 120));
    scrollContainer.scrollTop = targetTop;
    scrollTop = targetTop;

    if (firstRect) {
      const currentWidth = scrollContainer.clientWidth || viewportWidth;
      const currentStageWidth = computeStageWidth(docLayout.maxPageWidth, currentWidth);
      const pageLeft = (currentStageWidth - pageLayout.width) / 2;
      const matchLeft = pageLeft + firstRect.left * pageLayout.width;
      const matchRight = matchLeft + firstRect.width * pageLayout.width;
      if (currentWidth > 0) {
        if (
          matchLeft < scrollContainer.scrollLeft ||
          matchRight > scrollContainer.scrollLeft + currentWidth
        ) {
          scrollContainer.scrollLeft = Math.max(
            0,
            Math.round(matchLeft - currentWidth / 3),
          );
        }
      }
    }
  }

  function handleNextMatch() {
    if (searchMatches.length === 0) return;
    activeMatchIndex = (clampedMatchIndex + 1) % searchMatches.length;
    scrollToMatch(searchMatches[activeMatchIndex]);
  }

  function handlePreviousMatch() {
    if (searchMatches.length === 0) return;
    activeMatchIndex =
      (clampedMatchIndex - 1 + searchMatches.length) % searchMatches.length;
    scrollToMatch(searchMatches[activeMatchIndex]);
  }

  async function handleUnlockSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (unlocking) return;
    unlocking = true;
    try {
      await onUnlock(passwordValue);
    } finally {
      unlocking = false;
    }
  }

  /** Asks again for a page that was skipped, unless the user has scrolled past it by now. */
  function retryIfSuperseded(
    err: unknown,
    currentDocId: string,
    pageIndex: number,
    request: (docId: string, layouts: PdfPageLayout[]) => void,
  ) {
    if (!isSupersededError(err) || docId !== currentDocId || locked || pageManagerOpen) return;
    const layout = visibleLayouts.find((l) => l.pageIndex === pageIndex);
    if (layout) request(currentDocId, [layout]);
  }

  function requestVisibleRenders(
    currentDocId: string,
    layouts: PdfPageLayout[],
  ) {
    pageCache.reserve(visibleLayouts.length);
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    for (const pageLayout of layouts) {
      const targetPixelWidth = computeHiDpiPixelWidth(pageLayout.width, dpr);
      if (pageCache.getExact(pageLayout.pageIndex, targetPixelWidth)) {
        continue;
      }
      const flightKey = `${currentDocId}:${pageLayout.pageIndex}@${targetPixelWidth}`;
      if (inFlightRenders.has(flightKey)) {
        continue;
      }
      inFlightRenders.add(flightKey);
      void ipc
        .renderPdfPage(currentDocId, pageLayout.pageIndex, targetPixelWidth)
        .then((rendered) => {
          if (docId !== currentDocId) {
            releaseRenderedPage(rendered);
            return;
          }
          pageCache.set(pageLayout.pageIndex, targetPixelWidth, rendered);
          renderRevision += 1;
        })
        .finally(() => {
          inFlightRenders.delete(flightKey);
        })
        .catch((err) => {
          // Document may have been closed while render was in flight
          retryIfSuperseded(err, currentDocId, pageLayout.pageIndex, requestVisibleRenders);
        });
    }
  }

  function requestVisibleTextSpans(
    currentDocId: string,
    layouts: PdfPageLayout[],
  ) {
    for (const pageLayout of layouts) {
      if (pageTextCache.has(pageLayout.pageIndex)) continue;
      const flightKey = `${currentDocId}:${pageLayout.pageIndex}`;
      if (inFlightText.has(flightKey)) continue;
      inFlightText.add(flightKey);
      void ipc
        .getPdfPageText(currentDocId, pageLayout.pageIndex)
        .then((spans) => {
          if (docId !== currentDocId) return;
          setBoundedPageMap(pageTextCache, pageLayout.pageIndex, spans);
          textRevision += 1;
        })
        .finally(() => {
          inFlightText.delete(flightKey);
        })
        .catch((err) => {
          // Document may have been closed while text extraction was in flight
          retryIfSuperseded(err, currentDocId, pageLayout.pageIndex, requestVisibleTextSpans);
        });
    }
  }

  function requestVisibleTextBlocks(
    currentDocId: string,
    layouts: PdfPageLayout[],
  ) {
    for (const pageLayout of layouts) {
      if (pageTextBlockCache.has(pageLayout.pageIndex)) continue;
      const flightKey = `${currentDocId}:${pageLayout.pageIndex}`;
      if (inFlightTextBlocks.has(flightKey)) continue;
      inFlightTextBlocks.add(flightKey);
      void ipc
        .getPdfPageTextBlocks(currentDocId, pageLayout.pageIndex)
        .then((blocks) => {
          if (docId !== currentDocId) return;
          setBoundedPageMap(pageTextBlockCache, pageLayout.pageIndex, blocks);
          textBlockRevision += 1;
        })
        .catch(() => {
          // Document may have been closed while text block extraction was in flight
        })
        .finally(() => {
          inFlightTextBlocks.delete(flightKey);
        });
    }
  }

  /** Goes on with the same items after saving gave them other ids. */
  async function followIds(ids: PdfFollowedIds) {
    const keepTypingTextBox = keepTyping(textBoxTextareaEl);
    const formInput =
      document.activeElement?.closest<HTMLInputElement>("[data-field-id]") ?? null;
    const formFieldId = followId(ids.formFields, formInput?.dataset.fieldId ?? null);
    const keepTypingInForm = keepTyping(formInput);
    selectedAnnotationId = followId(ids.annotations, selectedAnnotationId);
    lastDraftAnnotationId = followId(ids.annotations, lastDraftAnnotationId);
    if (textBoxDrag) {
      const id = followId(ids.annotations, textBoxDrag.id);
      textBoxDrag = id === null ? null : { ...textBoxDrag, id };
    }
    formTextDrafts = followKeys(ids.formFields, formTextDrafts);
    committedFormTexts = followKeys(ids.formFields, committedFormTexts);
    void bookmarksDrawerRef?.followIds(ids);
    await tick();
    keepTypingTextBox(textBoxTextareaEl);
    if (formFieldId !== null) {
      keepTypingInForm(
        scrollContainer?.querySelector<HTMLInputElement>(`[data-field-id="${formFieldId}"]`),
      );
    }
  }

  $effect(() => session.onIdsFollowed((ids) => void followIds(ids)));

  // Reset per-document state when switching PDF tabs or unlocking
  $effect(() => {
    // A locked Document has no page area yet to fit the zoom to.
    const currentId = locked ? null : docId;
    if (currentId !== lastDocId) {
      lastDocId = currentId;
      lastPagesVersion = pagesVersion;
      pageCache.clear();
      inFlightRenders.clear();
      pageTextCache.clear();
      inFlightText.clear();
      pageTextBlockCache.clear();
      inFlightTextBlocks.clear();
      initialViewportDispatched = false;
      renderRevision = 0;
      textRevision = 0;
      textBlockRevision = 0;
      scrollTop = 0;
      searchMatches = [];
      activeMatchIndex = 0;
      activeTool = "select";
      pendingSelection = null;
      selectedAnnotationId = null;
      selectedImageId = null;
      editingTextBlock = null;
      editingTextDraft = "";
      formTextDrafts = {};
      committedFormTexts = {};
      textDraft = "";
      activeWindowDragCleanup?.();
      activeWindowDragCleanup = null;
      textBoxDrag = null;
      imageDrag = null;
      drawingInk = null;
      if (scrollContainer) {
        scrollContainer.scrollTop = 0;
        scrollContainer.scrollLeft = 0;
        viewportHeight = scrollContainer.clientHeight;
        viewportWidth = scrollContainer.clientWidth;
      }
      zoom = computeFitWidthZoom(pages, scrollContainer?.clientWidth ?? 0);
    }
  });

  // Invalidate cached page bitmaps, text spans & text blocks whenever page or content edits mutate the PDF
  $effect(() => {
    const currentVersion = pagesVersion;
    if (currentVersion !== lastPagesVersion) {
      lastPagesVersion = currentVersion;
      pageCache.clear();
      inFlightRenders.clear();
      pageTextCache.clear();
      inFlightText.clear();
      pageTextBlockCache.clear();
      inFlightTextBlocks.clear();
      initialViewportDispatched = false;
      renderRevision += 1;
      textRevision += 1;
      textBlockRevision += 1;
      pendingSelection = null;
      editingTextBlock = null;
    }
  });

  // Sync form text drafts whenever formFields change (including Undo/Redo and save), except where
  // the user is typing
  $effect(() => {
    const drafts = untrack(() => formTextDrafts);
    const nextDrafts: Record<string, string> = {};
    const nextCommitted: Record<string, string> = {};
    for (const f of formFields) {
      if (f.kind !== "text") continue;
      const draft = drafts[f.id];
      const isTyping = draft !== undefined && draft !== committedFormTexts[f.id];
      nextDrafts[f.id] = isTyping ? draft : f.value;
      nextCommitted[f.id] = f.value;
    }
    formTextDrafts = nextDrafts;
    committedFormTexts = nextCommitted;
  });

  // Clear selected image if removed via Undo/Redo
  $effect(() => {
    if (selectedImageId && !images.some((i) => i.id === selectedImageId)) {
      selectedImageId = null;
    }
  });

  // Sync draft text only when switching annotations or when current.note changed externally (e.g. Undo/Redo)
  $effect(() => {
    const current = selectedAnnotation;
    if (!current) {
      if (selectedAnnotationId !== null) {
        selectedAnnotationId = null;
        textDraft = "";
      }
      lastDraftAnnotationId = null;
      lastDraftAnnotationNote = "";
      return;
    }
    if (
      current.id !== lastDraftAnnotationId ||
      current.note !== lastDraftAnnotationNote
    ) {
      textDraft = current.note;
      lastDraftAnnotationId = current.id;
      lastDraftAnnotationNote = current.note;
    }
  });

  // Focus password field cleanly when locked or retrying after any wrong password attempt
  $effect(() => {
    if (!locked) {
      passwordValue = "";
      lastLockedPath = null;
      return;
    }
    const switchedLockedDoc = path !== lastLockedPath;
    if (switchedLockedDoc) {
      lastLockedPath = path;
      passwordValue = "";
    }
    const retryFlag = incorrectPassword;
    void passwordAttemptSeq;
    void tick().then(() => {
      passwordInputEl?.focus();
      if (retryFlag) {
        passwordInputEl?.select();
      }
    });
  });

  // Observe container resize so viewport metrics stay accurate
  $effect(() => {
    const el = scrollContainer;
    if (!el) return;
    viewportHeight = el.clientHeight;
    viewportWidth = el.clientWidth;

    const observer = new ResizeObserver(() => {
      viewportHeight = el.clientHeight;
      viewportWidth = el.clientWidth;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  // Lazily render visible pages at HiDPI resolution (center-first, coalescing rapid scroll/zoom bursts)
  $effect(() => {
    const currentId = docId;
    const isLocked = locked;
    const isManagingPages = pageManagerOpen;
    const layoutsToRender = visibleLayouts;
    const currentZoom = zoom;
    const currentPagesVersion = pagesVersion;
    const currentTool = activeTool;
    void currentZoom;
    void currentPagesVersion;

    if (isLocked || isManagingPages || !currentId || layoutsToRender.length === 0) return;

    const prioritizedLayouts = orderLayoutsFromViewportCenter(
      layoutsToRender,
      scrollTop,
      viewportHeight,
    );

    if (renderDebounceTimer) {
      clearTimeout(renderDebounceTimer);
      renderDebounceTimer = null;
    }

    const dispatchViewportWork = () => {
      requestVisibleRenders(currentId, prioritizedLayouts);
      requestVisibleTextSpans(currentId, prioritizedLayouts);
      if (currentTool === "editText") {
        requestVisibleTextBlocks(currentId, prioritizedLayouts);
      }
    };

    if (!initialViewportDispatched) {
      initialViewportDispatched = true;
      dispatchViewportWork();
      return;
    }

    const hasUnrenderedPage = prioritizedLayouts.some(
      (p) => !pageCache.hasAny(p.pageIndex),
    );
    const settleMs = hasUnrenderedPage
      ? SCROLL_RENDER_SETTLE_MS
      : ZOOM_RENDER_DEBOUNCE_MS;
    renderDebounceTimer = setTimeout(() => {
      renderDebounceTimer = null;
      dispatchViewportWork();
    }, settleMs);
  });

  // Debounced cross-page PDF text search when Find bar is open and the query, case or text changes
  $effect(() => {
    const currentId = docId;
    const isOpen = findBarOpen;
    const isLocked = locked;
    const query = searchQuery;
    const cs = caseSensitive;
    void pagesVersion;

    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }

    if (!isOpen || isLocked || !currentId || !query) {
      searchRequestSeq += 1;
      searchMatches = [];
      activeMatchIndex = 0;
      lastShownSearch = "";
      return;
    }

    const seq = ++searchRequestSeq;
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      void ipc
        .searchPdfDocument(currentId, query, cs)
        .then((results) => {
          if (seq !== searchRequestSeq || docId !== currentId) return;
          searchMatches = results;
          // After an edit the user stays where they are.
          const search = JSON.stringify([currentId, query, cs]);
          if (search === lastShownSearch) return;
          lastShownSearch = search;
          activeMatchIndex = 0;
          if (results.length > 0) {
            scrollToMatch(results[0]);
          }
        })
        .catch(() => {
          if (seq !== searchRequestSeq) return;
          searchMatches = [];
        });
    }, SEARCH_DEBOUNCE_MS);
  });

  onDestroy(() => {
    if (renderDebounceTimer) clearTimeout(renderDebounceTimer);
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    activeWindowDragCleanup?.();
    activeWindowDragCleanup = null;
    pageCache.clear();
  });
</script>

<svelte:window onkeydown={handleViewerKeydown} />

<div
  data-testid="pdf-viewer-viewport"
  data-zoom={zoom}
  onwheel={handleWheel}
  class="relative flex flex-1 flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-900"
>
  {#if locked}
    <div
      data-testid="pdf-password-prompt"
      class="flex flex-1 items-center justify-center p-6"
    >
      <form
        onsubmit={handleUnlockSubmit}
        class="w-full max-w-sm rounded-lg border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950"
      >
        <h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Password Required
        </h2>
        <p class="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
          {title} is password protected.
        </p>

        <label class="mt-4 block">
          <span class="sr-only">PDF password</span>
          <input
            bind:this={passwordInputEl}
            bind:value={passwordValue}
            type="password"
            aria-label="PDF password"
            placeholder="Enter password…"
            autocomplete="off"
            class="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
          />
        </label>

        {#if incorrectPassword}
          <p
            role="alert"
            class="mt-2 text-xs font-medium text-red-600 dark:text-red-400"
          >
            Incorrect password. Please try again.
          </p>
        {/if}

        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onclick={onCancelUnlock}
            class="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={unlocking || passwordValue.length === 0}
            class="rounded-md bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            Unlock
          </button>
        </div>
      </form>
    </div>
  {:else if pageManagerOpen && docId}
    <PdfPageManager
      {ipc}
      {docId}
      {pages}
      {pagesVersion}
      busy={pageOperationBusy}
      onRotate={onRotatePages}
      onMove={onMovePages}
      onReorder={onReorderPage}
      onDelete={onDeletePages}
      onInsertBlank={onInsertBlankPage}
      onMergePdf={onMergePdf}
      onExtractPages={onExtractPages}
      onClose={onClosePageManager}
    />
  {:else}
    {#if findBarOpen}
      <FindReplaceBar
        bind:this={findBarRef}
        mode="find"
        query={searchQuery}
        {caseSensitive}
        matchCount={searchMatches.length}
        activeMatchIndex={clampedMatchIndex}
        onQueryChange={(v) => {
          searchQuery = v;
          activeMatchIndex = 0;
        }}
        onToggleCaseSensitive={() => {
          caseSensitive = !caseSensitive;
          activeMatchIndex = 0;
        }}
        onPrevious={handlePreviousMatch}
        onNext={handleNextMatch}
        onClose={onCloseFindBar}
      />
    {/if}

    {#if !pageManagerOpen && pages.length > 0}
      <PdfPageNavigator
        currentPage={currentPageNumber}
        pageCount={pages.length}
        onGoToPage={handleGoToPage}
      />
    {/if}

    {#if annotationStripOpen}
      <PdfAnnotationStrip
        {activeTool}
        {activeHighlightColor}
        {activeBrushColor}
        {activeBrushWidth}
        {activeBrushOpacity}
        {activeInkColor}
        {activeInkWidth}
        hasTextSelection={pendingSelection !== null}
        {editTextNoBlocks}
        selectedTextBoxColor={selectedTextBoxAnnotation?.color ?? null}
        selectedTextBoxFontSize={selectedTextBoxAnnotation?.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE}
        onSelectPointer={handleSelectPointer}
        onSelectHighlight={handleSelectHighlight}
        onToggleHighlightBrush={handleToggleHighlightBrush}
        onSelectHighlightColor={handleSelectHighlightColor}
        onSelectBrushColor={handleSelectBrushColor}
        onSelectBrushWidth={handleSelectBrushWidth}
        onSelectBrushOpacity={handleSelectBrushOpacity}
        onSelectUnderline={handleSelectUnderline}
        onSelectStrikethrough={handleSelectStrikethrough}
        onTogglePinNote={handleTogglePinNote}
        onToggleTextBox={handleToggleTextBox}
        onSelectTextBoxColor={(colorHex) => {
          if (selectedTextBoxAnnotation) {
            handleRecolorAnnotation(selectedTextBoxAnnotation.id, colorHex);
          }
        }}
        onSelectTextBoxFontSize={(fontSizePt) => {
          if (selectedTextBoxAnnotation) {
            handleUpdateTextBoxFontSize(selectedTextBoxAnnotation.id, fontSizePt);
          }
        }}
        onToggleInk={handleToggleInk}
        onSelectInkColor={handleSelectInkColor}
        onSelectInkWidth={handleSelectInkWidth}
        onToggleEditText={handleToggleEditText}
        onInsertImage={() => void handleInsertImage()}
        onClose={handleCloseStrip}
      />
    {/if}

    <div class="flex flex-1 overflow-hidden">
      {#if bookmarksDrawerOpen}
        <BookmarksDrawer
          bind:this={bookmarksDrawerRef}
          {docId}
          {bookmarks}
          {annotations}
          onNavigate={handleNavigateBookmark}
          onAddBookmark={handleAddBookmark}
          onRenameBookmark={handleRenameBookmark}
          onReorderBookmark={handleReorderBookmark}
          onDeleteBookmark={handleDeleteBookmark}
          onNavigateAnnotation={handleNavigateAnnotation}
          onUpdateAnnotationNote={handleUpdateAnnotationNote}
          onDeleteAnnotation={handleDeleteAnnotation}
          onClose={onCloseBookmarksDrawer}
        />
      {/if}

      <div
        bind:this={scrollContainer}
        data-testid="pdf-scroll-container"
        onscroll={handleScroll}
        onmouseup={handlePageMouseUp}
        onclick={handleBackdropClick}
        role="presentation"
        class="relative flex-1 overflow-auto"
      >
      <div
        class="relative mx-auto"
        style={`height: ${docLayout.totalHeight}px; width: ${stageWidth}px;`}
      >
        {#each renderedVisiblePages as item (item.layout.pageIndex)}
          <div
            data-testid="pdf-page"
            data-page-index={item.layout.pageIndex}
            onmousedown={(e) => handlePageMouseDown(e, item.layout.pageIndex)}
            onclick={(e) => handlePageClick(e, item.layout.pageIndex)}
            role="presentation"
            style={`top: ${item.layout.top}px; left: 50%; transform: translateX(-50%); width: ${item.layout.width}px; height: ${item.layout.height}px;`}
            class={`absolute overflow-visible bg-white shadow-sm ring-1 ring-black/10 dark:ring-black/40 ${
              activeTool === "highlightBrush"
                ? "cursor-highlighter select-none"
                : activeTool === "highlight"
                  ? "cursor-highlighter"
                  : activeTool === "ink"
                    ? "cursor-fountain-pen select-none"
                    : activeTool === "note" || activeTool === "textBox"
                      ? "cursor-crosshair select-none"
                      : ""
            }`}
          >
            {#if item.rendered}
              <img
                {@attach detachImageOnUnmount}
                src={item.rendered.dataUrl}
                alt={`Page ${item.layout.pageIndex + 1} of ${pages.length}`}
                decoding="async"
                draggable="false"
                class="block h-full w-full select-none"
              />
            {:else}
              <div
                class="flex h-full w-full items-center justify-center bg-white text-xs text-zinc-400"
              >
                Page {item.layout.pageIndex + 1}
              </div>
            {/if}

            <PdfTextLayer
              spans={item.textSpans}
              pageWidth={item.layout.width}
              pageHeight={item.layout.height}
            />

            {#if item.pageAnnotations.some((a) => a.kind === "ink") || (drawingInk && drawingInk.pageIndex === item.layout.pageIndex)}
              <svg
                data-testid="pdf-ink-layer"
                viewBox={`0 0 ${item.layout.width} ${item.layout.height}`}
                class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              >
                {#each item.pageAnnotations as annot (annot.id)}
                  {#if annot.kind === "ink" && annot.inkStrokes}
                    <g
                      role="button"
                      tabindex={suppressAnnotationClicks ? -1 : 0}
                      data-testid="pdf-annotation"
                      data-annotation-id={annot.id}
                      data-annotation-kind="ink"
                      data-annotation-color={annot.color}
                      data-stroke-width={annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH}
                      aria-label={`${annotationDisplayLabel(annot)} on page ${annot.pageIndex + 1}`}
                      style={isHighlightBrushAnnotation(annot) ? "mix-blend-mode: multiply;" : undefined}
                      onmousedown={(e) => {
                        if (!suppressAnnotationClicks) e.stopPropagation();
                      }}
                      onclick={(e) => {
                        if (suppressAnnotationClicks) return;
                        e.stopPropagation();
                        selectAnnotation(annot, false);
                      }}
                      onkeydown={(e) => {
                        if (suppressAnnotationClicks) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          selectAnnotation(annot, false);
                        }
                      }}
                    >
                      {#each annot.inkStrokes as stroke, strokeIdx (strokeIdx)}
                        <path
                          d={buildSmoothSvgPath(stroke, item.layout.width, item.layout.height)}
                          fill="none"
                          stroke="transparent"
                          stroke-width={Math.max(14, (annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) * pageScale(item.layout) + 10)}
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          pointer-events={suppressAnnotationClicks ? "none" : "stroke"}
                          class="cursor-pointer"
                        />
                        <path
                          d={buildSmoothSvgPath(stroke, item.layout.width, item.layout.height)}
                          fill="none"
                          stroke={annot.color}
                          stroke-opacity={annot.opacity ?? 1}
                          stroke-width={(annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) * pageScale(item.layout)}
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          pointer-events="none"
                        />
                      {/each}
                      {#if selectedAnnotationId === annot.id && annot.rects[0]}
                        <rect
                          x={annot.rects[0].left * item.layout.width}
                          y={annot.rects[0].top * item.layout.height}
                          width={annot.rects[0].width * item.layout.width}
                          height={annot.rects[0].height * item.layout.height}
                          fill="none"
                          stroke="#18181B"
                          stroke-width="1"
                          stroke-dasharray="4 3"
                          pointer-events="none"
                        />
                      {/if}
                    </g>
                  {/if}
                {/each}
                {#if drawingInk && drawingInk.pageIndex === item.layout.pageIndex}
                  <path
                    data-testid="pdf-ink-preview"
                    d={buildSmoothSvgPath(drawingInk.points, item.layout.width, item.layout.height)}
                    fill="none"
                    stroke={activeTool === "highlightBrush" ? activeBrushColor : activeInkColor}
                    stroke-opacity={activeTool === "highlightBrush" ? activeBrushOpacity : 1}
                    stroke-width={(activeTool === "highlightBrush" ? activeBrushWidth : activeInkWidth) * pageScale(item.layout)}
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    style={activeTool === "highlightBrush" ? "mix-blend-mode: multiply;" : undefined}
                    pointer-events="none"
                  />
                {/if}
              </svg>
            {/if}

            {#if item.pageAnnotations.length > 0}
              <div class="pointer-events-none absolute inset-0">
                {#each item.pageAnnotations as annot (annot.id)}
                  {#if annot.kind === "note"}
                    {#if annot.rects[0]}
                      <button
                        type="button"
                        data-testid="pdf-annotation"
                        data-annotation-id={annot.id}
                        data-annotation-kind="note"
                        data-annotation-color={annot.color}
                        aria-label={annot.note ? `Note: ${annot.note}` : `Pinned Note on page ${annot.pageIndex + 1}`}
                        onmousedown={(e) => {
                          if (!suppressAnnotationClicks) e.stopPropagation();
                        }}
                        onclick={(e) => {
                          if (suppressAnnotationClicks) return;
                          e.stopPropagation();
                          selectAnnotation(annot, true);
                        }}
                        style={`left: ${annot.rects[0].left * 100}%; top: ${annot.rects[0].top * 100}%; background-color: ${annot.color};`}
                        class={`${suppressAnnotationClicks ? "pointer-events-none" : "pointer-events-auto"} absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-[11px] font-bold text-zinc-900 shadow-sm ring-1 ring-black/25 hover:scale-110 ${
                          selectedAnnotationId === annot.id ? "ring-2 ring-zinc-900" : ""
                        }`}
                      >
                        ✎
                      </button>
                    {/if}
                  {:else if annot.kind === "textBox"}
                    {#if effectiveTextBoxRect(annot)}
                      <div
                        data-testid="pdf-annotation"
                        data-annotation-id={annot.id}
                        data-annotation-kind="textBox"
                        data-annotation-color={annot.color}
                        onmousedown={(e) => {
                          if (!suppressAnnotationClicks) e.stopPropagation();
                        }}
                        onclick={(e) => {
                          if (suppressAnnotationClicks) return;
                          e.stopPropagation();
                          selectAnnotation(annot, true);
                        }}
                        onkeydown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            clearAnnotationSelection();
                          }
                        }}
                        role="presentation"
                        style={`left: ${(effectiveTextBoxRect(annot)!.left) * 100}%; top: ${(effectiveTextBoxRect(annot)!.top) * 100}%; width: ${(effectiveTextBoxRect(annot)!.width) * 100}%; height: ${(effectiveTextBoxRect(annot)!.height) * 100}%; color: ${annot.color};`}
                        class={`${suppressAnnotationClicks ? "pointer-events-none" : "pointer-events-auto"} absolute flex flex-col rounded border bg-white/90 shadow-xs ${
                          selectedAnnotationId === annot.id
                            ? "z-20 border-zinc-900 ring-1 ring-zinc-900/40"
                            : "border-zinc-400/70 hover:border-zinc-600"
                        }`}
                      >
                        {#if selectedAnnotationId === annot.id}
                          <div
                            onmousedown={(e) => startTextBoxDrag(e, annot, "move")}
                            onclick={(e) => e.stopPropagation()}
                            role="presentation"
                            class="flex shrink-0 cursor-move items-center justify-between gap-1 border-b border-zinc-200 bg-zinc-100/90 px-1 py-0.5 text-[10px] text-zinc-600 select-none"
                          >
                            <button
                              type="button"
                              data-testid="textbox-move-handle"
                              aria-label="Move Text Box"
                              title="Drag to move Text Box"
                              onmousedown={(e) => startTextBoxDrag(e, annot, "move")}
                              onclick={(e) => e.stopPropagation()}
                              class="cursor-move rounded px-1 font-medium hover:bg-zinc-200"
                            >
                              ⋮⋮ Move
                            </button>
                            <button
                              type="button"
                              aria-label="Delete Text Box"
                              title="Delete Text Box"
                              onmousedown={(e) => e.stopPropagation()}
                              onclick={(e) => {
                                e.stopPropagation();
                                handleDeleteAnnotation(annot.id);
                              }}
                              class="rounded px-1 font-medium text-red-600 hover:bg-red-50"
                            >
                              ✕
                            </button>
                          </div>
                          <textarea
                            bind:this={textBoxTextareaEl}
                            bind:value={textDraft}
                            aria-label="Text Box content"
                            placeholder="Type text…"
                            onblur={commitAnnotationText}
                            onmousedown={(e) => e.stopPropagation()}
                            onclick={(e) => e.stopPropagation()}
                            style={`font-size: ${textBoxFontSizePx(annot, item.layout)}px; color: ${annot.color};`}
                            class="min-h-0 flex-1 resize-none bg-transparent px-1.5 py-1 leading-snug outline-none"
                          ></textarea>
                          <button
                            type="button"
                            data-testid="textbox-resize-handle"
                            aria-label="Resize Text Box"
                            title="Drag to resize Text Box"
                            onmousedown={(e) => startTextBoxDrag(e, annot, "resize")}
                            onclick={(e) => e.stopPropagation()}
                            class="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-xs border border-zinc-900 bg-white shadow-xs"
                          ></button>
                        {:else}
                          <div
                            style={`font-size: ${textBoxFontSizePx(annot, item.layout)}px;`}
                            class="h-full w-full overflow-hidden whitespace-pre-wrap break-words px-1.5 py-1 leading-snug"
                          >
                            {annot.note || "Text Box"}
                          </div>
                        {/if}
                      </div>
                    {/if}
                  {:else if annot.kind !== "ink"}
                    {#each annot.rects as rect, rectIdx (rectIdx)}
                      <button
                        type="button"
                        data-testid={rectIdx === 0 ? "pdf-annotation" : "pdf-annotation-segment"}
                        data-annotation-id={annot.id}
                        data-annotation-kind={annot.kind}
                        data-annotation-color={annot.color}
                        aria-label={`${annotationKindLabel(annot.kind)}: ${annot.quotedText || `Page ${annot.pageIndex + 1}`}`}
                        onmousedown={(e) => {
                          if (!suppressAnnotationClicks) e.stopPropagation();
                        }}
                        onclick={(e) => {
                          if (suppressAnnotationClicks) return;
                          e.stopPropagation();
                          selectAnnotation(annot, false);
                        }}
                        style={`left: ${rect.left * 100}%; top: ${rect.top * 100}%; width: ${rect.width * 100}%; height: ${rect.height * 100}%; ${
                          annot.kind === "highlight"
                            ? `background-color: ${annot.color}70;`
                            : annot.kind === "underline"
                              ? `border-${textBaselineSide(annot)}: 2px solid ${annot.color};`
                              : ""
                        }`}
                        class={`${suppressAnnotationClicks ? "pointer-events-none" : "pointer-events-auto"} absolute cursor-pointer rounded-[2px] border-0 p-0 ${
                          selectedAnnotationId === annot.id ? "ring-1 ring-zinc-900/70" : ""
                        }`}
                      >
                        {#if annot.kind === "strikethrough"}
                          <span
                            style={`background-color: ${annot.color};`}
                            class={`pointer-events-none absolute ${
                              isSideways(annot.textRotation ?? 0)
                                ? "bottom-0 left-1/2 top-0 w-[2px] -translate-x-1/2"
                                : "left-0 right-0 top-1/2 h-[2px] -translate-y-1/2"
                            }`}
                          ></span>
                        {/if}
                        {#if rectIdx === 0 && annot.kind === "highlight" && annot.note.trim().length > 0}
                          <span
                            data-testid="highlight-note-badge"
                            title={annot.note}
                            class="pointer-events-none absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-zinc-900 text-[8px] text-white shadow-xs"
                          >
                            ✎
                          </span>
                        {/if}
                      </button>
                    {/each}
                  {/if}
                {/each}
              </div>
            {/if}

            {#if selectedAnnotation && selectedAnnotation.kind !== "textBox" && selectedAnnotation.pageIndex === item.layout.pageIndex && selectedAnnotation.rects[0]}
              <div
                data-testid="pdf-annotation-popover"
                role="dialog"
                tabindex="-1"
                aria-label={`${annotationDisplayLabel(selectedAnnotation)} details`}
                onmousedown={(e) => e.stopPropagation()}
                onclick={(e) => e.stopPropagation()}
                onkeydown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    clearAnnotationSelection();
                  }
                }}
                style={`left: ${Math.min(68, Math.max(2, selectedAnnotation.rects[0].left * 100))}%; top: ${Math.min(82, (selectedAnnotation.rects[0].top + selectedAnnotation.rects[0].height) * 100 + 2)}%;`}
                class="absolute z-30 w-64 rounded-lg border border-zinc-200 bg-white p-3 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
              >
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-zinc-800 dark:text-zinc-100">
                      {annotationDisplayLabel(selectedAnnotation)}
                    </span>
                    <div class="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Delete annotation"
                        onclick={() => handleDeleteAnnotation(selectedAnnotation.id)}
                        class="rounded px-1.5 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/60"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        aria-label="Close annotation popover"
                        onclick={clearAnnotationSelection}
                        class="rounded px-1 py-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                      >
                        &#x2715;
                      </button>
                    </div>
                  </div>

                  {#if selectedAnnotation.quotedText}
                    <p class="mt-1.5 line-clamp-2 border-l-2 border-zinc-300 pl-2 text-[11px] italic text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                      {selectedAnnotation.quotedText}
                    </p>
                  {/if}

                  {#if selectedAnnotation.kind === "ink"}
                    <div class="mt-2 flex items-center gap-1.5">
                      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Color</span>
                      {#each selectedStrokePalette as swatch (swatch.id)}
                        <button
                          type="button"
                          aria-label={`Recolor ${swatch.name}`}
                          title={swatch.name}
                          onclick={() =>
                            handleRecolorAnnotation(selectedAnnotation.id, swatch.hex)
                          }
                          style={`background-color: ${swatch.hex};`}
                          class={`h-4 w-4 rounded-full ${
                            sameHexColor(selectedAnnotation.color, swatch.hex)
                              ? "ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-900"
                              : "ring-1 ring-black/15"
                          }`}
                        ></button>
                      {/each}
                    </div>
                    <div class="mt-2 flex items-center gap-1">
                      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Size</span>
                      {#each selectedStrokeOptions as opt (opt.id)}
                        <button
                          type="button"
                          onclick={() => handleUpdateInkWidth(selectedAnnotation.id, opt.widthPt)}
                          class={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                            Math.abs((selectedAnnotation.strokeWidth ?? selectedDefaultStrokeWidth) - opt.widthPt) < 0.01
                              ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                          }`}
                        >
                          {opt.label}
                        </button>
                      {/each}
                    </div>
                    {#if selectedAnnotationIsBrush}
                      <div class="mt-2 flex items-center gap-2">
                        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Opacity</span>
                        <input
                          type="range"
                          aria-label="Selected brush opacity"
                          min={Math.round(MIN_HIGHLIGHT_BRUSH_OPACITY * 100)}
                          max={Math.round(MAX_HIGHLIGHT_BRUSH_OPACITY * 100)}
                          step={5}
                          value={Math.round((selectedAnnotation.opacity ?? HIGHLIGHT_BRUSH_OPACITY) * 100)}
                          oninput={(e) =>
                            handleUpdateInkOpacity(
                              selectedAnnotation.id,
                              Number((e.currentTarget as HTMLInputElement).value) / 100,
                            )}
                          class="h-1.5 flex-1 cursor-pointer accent-zinc-800 dark:accent-zinc-200"
                        />
                        <span class="w-8 text-right text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
                          {Math.round((selectedAnnotation.opacity ?? HIGHLIGHT_BRUSH_OPACITY) * 100)}%
                        </span>
                      </div>
                    {/if}
                  {:else if selectedAnnotation.kind !== "note"}
                    <div class="mt-2 flex items-center gap-1.5">
                      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Color</span>
                      {#each HIGHLIGHT_PALETTE as swatch (swatch.id)}
                        <button
                          type="button"
                          aria-label={`Recolor ${swatch.name}`}
                          title={swatch.name}
                          onclick={() =>
                            handleRecolorAnnotation(selectedAnnotation.id, swatch.hex)
                          }
                          style={`background-color: ${swatch.hex};`}
                          class={`h-4 w-4 rounded-full ${
                            sameHexColor(selectedAnnotation.color, swatch.hex)
                              ? "ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-900"
                              : "ring-1 ring-black/15"
                          }`}
                        ></button>
                      {/each}
                    </div>
                  {/if}

                  {#if selectedAnnotation.kind === "highlight" || selectedAnnotation.kind === "note"}
                    <label class="mt-2 block">
                      <span class="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                        {selectedAnnotation.kind === "highlight" ? "Attached Note" : "Note"}
                      </span>
                      <textarea
                        bind:this={noteTextareaEl}
                        bind:value={textDraft}
                        rows="3"
                        aria-label="Annotation note"
                        placeholder="Add a note…"
                        onblur={commitAnnotationText}
                        class="w-full resize-none rounded border border-zinc-300 bg-white px-2 py-1.5 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      ></textarea>
                    </label>
                    <div class="mt-2 flex justify-end">
                      <button
                        type="button"
                        onclick={clearAnnotationSelection}
                        class="rounded bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                      >
                        Save Note
                      </button>
                    </div>
                  {/if}
              </div>
            {/if}

            {#if item.matches.length > 0}
              <div class="pointer-events-none absolute inset-0">
                {#each item.matches as match (match.matchIndex)}
                  {#each match.rects as rect, rectIdx (rectIdx)}
                    <span
                      data-testid="pdf-search-match"
                      data-active={match.matchIndex === clampedMatchIndex ? "true" : "false"}
                      style={`left: ${rect.left * 100}%; top: ${rect.top * 100}%; width: ${rect.width * 100}%; height: ${rect.height * 100}%;`}
                      class={`absolute rounded-[2px] ${
                        match.matchIndex === clampedMatchIndex
                          ? "jazz-pdf-search-match-active"
                          : "jazz-pdf-search-match"
                      }`}
                    ></span>
                  {/each}
                {/each}
              </div>
            {/if}

            {#if activeTool === "editText" && item.textBlocks.length > 0}
              <div
                data-testid="pdf-text-blocks-layer"
                class="pointer-events-none absolute inset-0 z-20"
              >
                {#each item.textBlocks as block (block.objectIndex)}
                  {#if editingTextBlock && editingTextBlock.pageIndex === block.pageIndex && editingTextBlock.objectIndex === block.objectIndex}
                    <div
                      onmousedown={(e) => e.stopPropagation()}
                      onclick={(e) => e.stopPropagation()}
                      role="presentation"
                      style={`left: ${Math.min(62, block.rect.left * 100)}%; top: ${block.rect.top * 100}%; min-width: ${Math.max(24, Math.min(80, block.rect.width * 100))}%; max-width: 92%;`}
                      class="pointer-events-auto absolute z-30 flex flex-col gap-1 rounded border border-blue-600 bg-white p-1.5 shadow-md"
                    >
                      <div class="flex items-center gap-1">
                        <input
                          bind:this={editingTextInputEl}
                          bind:value={editingTextDraft}
                          type="text"
                          data-testid="pdf-text-block-editor"
                          aria-label="Edit PDF text block"
                          onkeydown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void commitTextBlockEdit();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelTextBlockEdit();
                            }
                          }}
                          class="min-w-0 flex-1 rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-xs text-zinc-900 outline-none focus:border-blue-500"
                        />
                        <button
                          type="button"
                          onclick={() => void commitTextBlockEdit()}
                          class="rounded bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-zinc-800"
                        >
                          Apply
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel text edit"
                          onclick={cancelTextBlockEdit}
                          class="rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                        >
                          Cancel
                        </button>
                      </div>
                      {#if block.isSubsetFont}
                        <span
                          data-testid="subset-font-fallback-badge"
                          class="text-[10px] text-amber-700"
                        >
                          Subset font (using {block.fallbackFont})
                        </span>
                      {/if}
                    </div>
                  {:else}
                    <button
                      type="button"
                      data-testid="pdf-text-block"
                      data-object-index={block.objectIndex}
                      data-subset-font={block.isSubsetFont ? "true" : "false"}
                      aria-label={`Edit text block: ${block.text}`}
                      onmousedown={(e) => e.stopPropagation()}
                      onclick={(e) => {
                        e.stopPropagation();
                        void startEditingTextBlock(block);
                      }}
                      style={`left: ${block.rect.left * 100}%; top: ${block.rect.top * 100}%; width: ${block.rect.width * 100}%; height: ${block.rect.height * 100}%;`}
                      class="pointer-events-auto absolute cursor-text rounded-[2px] border border-dashed border-blue-500/70 bg-blue-500/10 transition-colors hover:border-blue-600 hover:bg-blue-500/20"
                    ></button>
                  {/if}
                {/each}
              </div>
            {/if}

            {#if item.pageImages.length > 0}
              <div class="pointer-events-none absolute inset-0 z-20">
                {#each item.pageImages as img (img.id)}
                  <div
                    data-testid="pdf-image-placement"
                    data-image-id={img.id}
                    onmousedown={(e) => {
                      if (!suppressAnnotationClicks) e.stopPropagation();
                    }}
                    onclick={(e) => {
                      if (suppressAnnotationClicks) return;
                      e.stopPropagation();
                      selectedAnnotationId = null;
                      selectedImageId = img.id;
                      onOpenAnnotationStrip();
                    }}
                    role="presentation"
                    style={`left: ${effectiveImageRect(img).left * 100}%; top: ${effectiveImageRect(img).top * 100}%; width: ${effectiveImageRect(img).width * 100}%; height: ${effectiveImageRect(img).height * 100}%;`}
                    class={`${suppressAnnotationClicks ? "pointer-events-none" : "pointer-events-auto"} absolute rounded border ${
                      selectedImageId === img.id
                        ? "z-30 border-blue-600 ring-1 ring-blue-600/40"
                        : "border-transparent hover:border-zinc-400"
                    }`}
                  >
                    <img
                      src={img.imageDataUrl}
                      alt="Inserted graphic"
                      draggable="false"
                      style={imageContentStyle(img, effectiveImageRect(img), item.layout.width, item.layout.height)}
                      class="absolute left-1/2 top-1/2 max-w-none select-none object-fill"
                    />
                    {#if selectedImageId === img.id}
                      <div class="absolute -top-6 left-0 flex items-center gap-1 rounded border border-zinc-200 bg-white px-1 py-0.5 text-[10px] text-zinc-700 shadow-xs">
                        <button
                          type="button"
                          data-testid="image-move-handle"
                          aria-label="Move Image"
                          title="Drag to move Image"
                          onmousedown={(e) => startImageDrag(e, img, "move")}
                          class="cursor-move rounded px-1 font-medium hover:bg-zinc-100"
                        >
                          ⋮⋮ Move
                        </button>
                        <button
                          type="button"
                          aria-label="Delete Image"
                          title="Delete Image"
                          onclick={(e) => {
                            e.stopPropagation();
                            handleDeleteImage(img.id);
                          }}
                          class="rounded px-1 font-medium text-red-600 hover:bg-red-50"
                        >
                          ✕
                        </button>
                      </div>
                      <button
                        type="button"
                        data-testid="image-resize-handle"
                        aria-label="Resize Image"
                        title="Drag to resize Image"
                        onmousedown={(e) => startImageDrag(e, img, "resize")}
                        class="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-xs border border-blue-600 bg-white shadow-xs"
                      ></button>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}

            {#if item.pageFormFields.length > 0}
              <div
                data-testid="pdf-acroform-layer"
                class="pointer-events-none absolute inset-0 z-10"
              >
                {#each item.pageFormFields as field (field.id)}
                  <div
                    style={`left: ${field.rect.left * 100}%; top: ${field.rect.top * 100}%; width: ${field.rect.width * 100}%; height: ${field.rect.height * 100}%;`}
                    class={`${suppressAnnotationClicks ? "pointer-events-none" : "pointer-events-auto"} absolute flex items-center`}
                    onmousedown={(e) => {
                      if (!suppressAnnotationClicks) e.stopPropagation();
                    }}
                    onclick={(e) => e.stopPropagation()}
                    role="presentation"
                  >
                    {#if field.kind === "text"}
                      {#if field.multiline}
                        <textarea
                          data-testid="pdf-form-field"
                          data-field-id={field.id}
                          data-field-name={field.name}
                          data-field-kind="text"
                          aria-label={field.name}
                          disabled={field.readOnly}
                          value={formTextDrafts[field.id] ?? field.value}
                          oninput={(e) => {
                            formTextDrafts = {
                              ...formTextDrafts,
                              [field.id]: (e.currentTarget as HTMLTextAreaElement).value,
                            };
                          }}
                          onblur={() => commitFormTextField(field)}
                          class="h-full w-full resize-none rounded-[2px] border border-blue-400/70 bg-white/95 px-1 py-0.5 text-xs text-zinc-900 outline-none focus:border-blue-600 focus:bg-white"
                        ></textarea>
                      {:else}
                        <input
                          type="text"
                          data-testid="pdf-form-field"
                          data-field-id={field.id}
                          data-field-name={field.name}
                          data-field-kind="text"
                          aria-label={field.name}
                          disabled={field.readOnly}
                          value={formTextDrafts[field.id] ?? field.value}
                          oninput={(e) => {
                            formTextDrafts = {
                              ...formTextDrafts,
                              [field.id]: (e.currentTarget as HTMLInputElement).value,
                            };
                          }}
                          onblur={() => commitFormTextField(field)}
                          onkeydown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitFormTextField(field);
                            }
                          }}
                          class="h-full w-full rounded-[2px] border border-blue-400/70 bg-white/95 px-1 text-xs text-zinc-900 outline-none focus:border-blue-600 focus:bg-white"
                        />
                      {/if}
                    {:else if field.kind === "checkbox"}
                      <input
                        type="checkbox"
                        data-testid="pdf-form-field"
                        data-field-id={field.id}
                        data-field-name={field.name}
                        data-field-kind="checkbox"
                        aria-label={field.name}
                        disabled={field.readOnly}
                        checked={field.checked}
                        onchange={(e) =>
                          handleToggleFormCheckbox(
                            field,
                            (e.currentTarget as HTMLInputElement).checked,
                          )
                        }
                        class="h-full w-full cursor-pointer accent-blue-600"
                      />
                    {:else if field.kind === "radio"}
                      <input
                        type="radio"
                        data-testid="pdf-form-field"
                        data-field-id={field.id}
                        data-field-name={field.name}
                        data-field-kind="radio"
                        name={`pdf-radio-${docId}-${field.name}`}
                        value={field.exportValue}
                        aria-label={`${field.name} ${field.exportValue}`}
                        disabled={field.readOnly}
                        checked={field.checked}
                        onchange={() => handleSelectFormRadio(field)}
                        class="h-full w-full cursor-pointer accent-blue-600"
                      />
                    {:else if field.kind === "select"}
                      <select
                        data-testid="pdf-form-field"
                        data-field-id={field.id}
                        data-field-name={field.name}
                        data-field-kind="select"
                        aria-label={field.name}
                        disabled={field.readOnly}
                        value={field.value}
                        onchange={(e) =>
                          handleSelectFormOption(
                            field,
                            (e.currentTarget as HTMLSelectElement).value,
                          )
                        }
                        class="h-full w-full rounded-[2px] border border-blue-400/70 bg-white/95 px-1 text-xs text-zinc-900 outline-none focus:border-blue-600 focus:bg-white"
                      >
                        {#each field.options as option (option)}
                          <option value={option}>{option}</option>
                        {/each}
                      </select>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
      </div>
    </div>
  {/if}
</div>
