<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { JazzDocsIpc, PdfBookmarkItem } from "../lib/ipc";
  import { PdfAnnotationEditing } from "../lib/pdfAnnotationEditing.svelte";
  import {
    clampHighlightBrushOpacity,
    DEFAULT_TEXT_BOX_FONT_SIZE,
    type PdfTextMarkupKind,
  } from "../lib/pdfAnnotations";
  import {
    addBookmarkToTree,
    deleteBookmarkInTree,
    nextUniqueBookmarkId,
    renameBookmarkInTree,
    reorderBookmarkInTree,
  } from "../lib/pdfBookmarks";
  import { WindowDrag } from "../lib/pdfDrag.svelte";
  import { PdfFormFilling } from "../lib/pdfFormFilling.svelte";
  import { PdfImageEditing } from "../lib/pdfImageEditing.svelte";
  import { PdfInkDrawing } from "../lib/pdfInkDrawing.svelte";
  import { PdfPageView } from "../lib/pdfPageView.svelte";
  import { PdfSearch } from "../lib/pdfSearch.svelte";
  import { PdfTextEditing } from "../lib/pdfTextEditing.svelte";
  import { PdfTools, type PdfAnnotationTool } from "../lib/pdfTools.svelte";
  import type { PdfViewerHost } from "../lib/pdfViewerHost";
  import { spreadOfPage } from "../lib/pdfSpreads";
  import type { ReadingWindow } from "../lib/readingMode.svelte";
  import { bookmarkDestinationToScrollTop, type PdfPageLayout } from "../lib/pdfViewport";
  import type { PdfDocumentSession } from "../lib/pdfSession.svelte";
  import BookmarksDrawer from "./BookmarksDrawer.svelte";
  import FindReplaceBar from "./FindReplaceBar.svelte";
  import PdfAnnotationLayer from "./PdfAnnotationLayer.svelte";
  import PdfAnnotationPopover from "./PdfAnnotationPopover.svelte";
  import PdfAnnotationStrip from "./PdfAnnotationStrip.svelte";
  import PdfFormLayer from "./PdfFormLayer.svelte";
  import PdfImageLayer from "./PdfImageLayer.svelte";
  import PdfInkLayer from "./PdfInkLayer.svelte";
  import PdfPageManager from "./PdfPageManager.svelte";
  import PdfPageNavigator from "./PdfPageNavigator.svelte";
  import PdfPasswordPrompt from "./PdfPasswordPrompt.svelte";
  import PdfReadingView from "./PdfReadingView.svelte";
  import PdfSearchLayer from "./PdfSearchLayer.svelte";
  import PdfTextBlockLayer from "./PdfTextBlockLayer.svelte";
  import PdfTextLayer from "./PdfTextLayer.svelte";

  interface Props {
    ipc: JazzDocsIpc;
    session: PdfDocumentSession;
    findBarOpen: boolean;
    bookmarksDrawerOpen: boolean;
    /** Shows the PDF Document in Reading Mode. */
    isReading: boolean;
    onToggleEditMode: () => void;
    onLeaveReading: () => void;
    readingWindow: ReadingWindow;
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
    isReading,
    onToggleEditMode,
    onLeaveReading,
    readingWindow,
    onUnlock,
    onCancelUnlock,
    onCloseFindBar,
    onCloseBookmarksDrawer,
    onError,
    onZoomChange,
  }: Props = $props();

  const docId = $derived(session.docId);
  const pages = $derived(session.pages);
  const pagesVersion = $derived(session.pagesVersion);
  const bookmarks = $derived(session.bookmarks);
  const locked = $derived(session.locked);
  const pageManagerOpen = $derived(session.pageManagerOpen);

  let stripHeight = $state(0);
  let findBarRef = $state<FindReplaceBar | null>(null);
  let bookmarksDrawerRef = $state<BookmarksDrawer | null>(null);

  /** Where the normal view was when Reading Mode began. */
  interface ReadingStart {
    pageIndex: number;
    scrollTop: number;
  }

  let lastDocId: string | null = null;
  let lastPagesVersion = 0;

  function detachImageOnUnmount(img: HTMLImageElement) {
    return () => {
      img.removeAttribute("src");
    };
  }

  export function zoomIn() {
    view.zoomBy(15);
  }

  export function zoomOut() {
    view.zoomBy(-15);
  }

  export function resetZoom() {
    view.resetZoom();
  }

  export function setZoom(percent: number) {
    view.setZoom(percent);
  }

  $effect(() => {
    onZoomChange?.(view.zoom);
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
    annotations.commitText();
    forms.commitAll();
    void textEditing.commit();
    await editedSession.changesApplied();
  }

  function handleNavigateBookmark(bookmark: PdfBookmarkItem) {
    view.scrollTo(
      bookmarkDestinationToScrollTop(view.layout.layouts, pages, bookmark.pageIndex, bookmark.yPt),
    );
  }

  function handleAddBookmark() {
    const location = view.location();
    if (!location) return;

    const newBookmark: PdfBookmarkItem = {
      id: nextUniqueBookmarkId(bookmarks),
      title: `Page ${location.pageIndex + 1}`,
      pageIndex: location.pageIndex,
      yPt: location.yPt,
      children: [],
    };
    session.setBookmarks(addBookmarkToTree(bookmarks, newBookmark));
  }

  /** Commits what the user is typing on the pages, except in form fields. */
  function commitPageTyping(): Promise<void> {
    annotations.commitText();
    return textEditing.commit();
  }

  function finishForAnotherTool() {
    void commitPageTyping();
    annotations.forgetPendingSelection();
    annotations.deselect();
    images.deselect();
  }

  function toggleTool(tool: PdfAnnotationTool) {
    finishForAnotherTool();
    tools.toggle(tool);
  }

  /** Marks the selected text, or without any picks up the tool for it. */
  function handleSelectMarkup(kind: PdfTextMarkupKind) {
    if (!annotations.markSelectedText(kind)) toggleTool(kind);
  }

  function handleSelectHighlightColor(colorHex: string) {
    annotations.highlightColor = colorHex;
    if (annotations.markSelectedText("highlight")) return;
    if (annotations.recolorSelectedMarkup(colorHex)) return;
    finishForAnotherTool();
    tools.active = "highlight";
  }

  function handleSelectPointer() {
    void commitPageTyping();
    annotations.forgetPendingSelection();
    tools.putDown();
  }

  /** Leaves Edit Mode and puts down the tool the user was working with. */
  export function leaveEditMode() {
    finishForAnotherTool();
    windowDrag.cancel();
    annotations.reset();
    images.reset();
    ink.cancel();
    tools.putDown();
    session.annotationStripOpen = false;
  }

  function handlePageMouseUp() {
    if (locked || !docId) return;
    if (annotations.isDragging || images.isDragging || ink.isDrawing) return;
    annotations.takeSelectedText();
  }

  function handlePageMouseDown(event: MouseEvent, pageIndex: number) {
    if (locked || !docId || event.button !== 0) return;
    if (tools.isFreehand) {
      ink.start(event, pageIndex);
      return;
    }
    if (tools.active !== "select" && !tools.markupKind) return;

    // Close an open popover, so that it never blocks dragging across the lines below it.
    if (tools.markupKind) annotations.clearSelection();

    // The user can also let go of selected text outside the pages.
    const target = event.target as HTMLElement | null;
    if (!target?.closest('[data-testid="pdf-text-layer"]')) return;
    window.addEventListener(
      "mouseup",
      (upEvent) => {
        const upTarget = upEvent.target as Node | null;
        if (!upTarget || !view.scrollContainer?.contains(upTarget)) handlePageMouseUp();
      },
      { once: true },
    );
  }

  /** The page that the user would come back to counts, so that opening the book moves nothing. */
  function handlePageRead(readDocId: string | null, start: ReadingStart, pageIndex: number) {
    if (docId !== readDocId) return;
    const isSamePlace = spreadOfPage(start.pageIndex) === spreadOfPage(pageIndex);
    session.pageNumber = (isSamePlace ? start.pageIndex : pageIndex) + 1;
  }

  /** Back to the normal view, on the page that the user read last. */
  function handleReadingEnd(readDocId: string | null, start: ReadingStart, pageIndex: number) {
    void tick().then(() => {
      if (isReading) return;
      if (docId !== readDocId) {
        view.takeBack({ pageIndex: session.pageNumber - 1 });
        return;
      }
      // Reading Mode only has the Highlight Brush, which the user did not choose here.
      if (session.annotationStripOpen) leaveEditMode();
      const isSamePlace = spreadOfPage(start.pageIndex) === spreadOfPage(pageIndex);
      view.takeBack(isSamePlace ? { scrollTop: start.scrollTop } : { pageIndex });
    });
  }

  function clearPageSelection() {
    if (annotations.hasSelected) annotations.clearSelection();
    images.deselect();
  }

  function handleBackdropClick(event: MouseEvent) {
    if (locked || !docId) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-testid="pdf-page"]')) return;
    clearPageSelection();
    void textEditing.commit();
  }

  function handlePageClick(event: MouseEvent, pageIndex: number) {
    if (locked || !docId || annotations.takeSuppressedClick()) return;
    const { active } = tools;
    if (active === "select" || tools.markupKind) clearPageSelection();
    else if (active === "editText") void textEditing.commit();
    else if (active === "note" || active === "textBox") annotations.place(event, pageIndex, active);
  }

  function handleViewerKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || locked || !docId || pageManagerOpen) return;

    if (event.key === "Escape") {
      if (textEditing.isEditing) textEditing.cancel();
      else if (annotations.hasSelected) annotations.clearSelection();
      else if (images.hasSelected) images.deselect();
      else if (tools.active !== "select") handleSelectPointer();
      else return;
      event.preventDefault();
      return;
    }

    const target = event.target as HTMLElement | null;
    const isInput =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      Boolean(target?.isContentEditable);
    if ((event.key !== "Delete" && event.key !== "Backspace") || isInput) return;
    if (annotations.hasSelected) annotations.deleteSelected();
    else if (images.hasSelected) images.deleteSelected();
    else return;
    event.preventDefault();
  }

  $effect(() =>
    session.onIdsFollowed((ids) => {
      void annotations.followIds(ids);
      void forms.followIds(ids, view.scrollContainer);
      void bookmarksDrawerRef?.followIds(ids);
    }),
  );

  // Reset per-document state when switching PDF tabs or unlocking
  $effect(() => {
    // A locked Document has no page area yet to fit the zoom to.
    const currentId = locked ? null : docId;
    if (currentId !== lastDocId) {
      lastDocId = currentId;
      lastPagesVersion = pagesVersion;
      view.reset();
      textEditing.reset();
      images.reset();
      search.reset();
      tools.putDown();
      forms.reset();
      windowDrag.cancel();
      annotations.reset();
      ink.cancel();
    }
  });

  // Invalidate cached page bitmaps, text spans & text blocks whenever page or content edits mutate the PDF
  $effect(() => {
    const currentVersion = pagesVersion;
    if (currentVersion !== lastPagesVersion) {
      lastPagesVersion = currentVersion;
      view.invalidate();
      textEditing.invalidate();
      annotations.forgetPendingSelection();
    }
  });

  // The features. Effects run in the order they are created, so these have to come after the ones
  // above: a feature's own effects must find its state already reset.
  const host: PdfViewerHost = {
    get ipc() {
      return ipc;
    },
    get session() {
      return session;
    },
  };
  const tools = new PdfTools();
  const windowDrag = new WindowDrag();
  const view = new PdfPageView(host, () =>
    tools.active === "editText" ? textEditing.requestBlocks : null,
    () => (session.annotationStripOpen ? stripHeight : 0),
  );
  const annotations = new PdfAnnotationEditing(host, view, tools, windowDrag);
  const ink = new PdfInkDrawing(host, tools, windowDrag);
  const textEditing = new PdfTextEditing(host, tools);
  const images = new PdfImageEditing(host, {
    view,
    tools,
    windowDrag,
    commitTyping: commitPageTyping,
    onSelect: () => annotations.deselect(),
    onError: (message) => onError(message),
  });
  const forms = new PdfFormFilling(host);
  const search = new PdfSearch(host, view, () => findBarOpen);

  // This comes after the reset above, so the page of one PDF Document never goes to another.
  $effect(() => {
    if (!locked && view.shownPageNumber !== null) session.pageNumber = view.shownPageNumber;
  });
</script>

<svelte:window onkeydown={handleViewerKeydown} />

{#snippet pageLayers(layout: PdfPageLayout)}
  {#if !isReading}
    <PdfTextLayer
      spans={view.textOf(layout.pageIndex)}
      pageWidth={layout.width}
      pageHeight={layout.height}
    />
  {/if}

  <PdfInkLayer
    {annotations}
    {ink}
    {layout}
    scale={view.scale(layout)}
    clickThrough={isReading || tools.worksOnPage}
  />
  <PdfAnnotationLayer
    {annotations}
    pageIndex={layout.pageIndex}
    scale={view.scale(layout)}
    clickThrough={isReading || tools.worksOnPage}
  />
  <PdfAnnotationPopover {annotations} pageIndex={layout.pageIndex} />
  <PdfSearchLayer {search} pageIndex={layout.pageIndex} />

  <PdfTextBlockLayer {textEditing} pageIndex={layout.pageIndex} />

  <PdfImageLayer
    {images}
    pageIndex={layout.pageIndex}
    pageWidth={layout.width}
    pageHeight={layout.height}
    clickThrough={isReading || tools.worksOnPage}
  />

  <PdfFormLayer
    {forms}
    pageIndex={layout.pageIndex}
    {docId}
    clickThrough={isReading || tools.worksOnPage}
  />
{/snippet}

<div
  data-testid="pdf-viewer-viewport"
  data-zoom={view.zoom}
  onwheel={view.handleWheel}
  class="relative flex flex-1 flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-900"
>
  {#if locked}
    <PdfPasswordPrompt {session} {onUnlock} onCancel={onCancelUnlock} />
  {:else if pageManagerOpen && docId}
    <PdfPageManager
      {ipc}
      {docId}
      {pages}
      {pagesVersion}
      busy={session.pageOperationBusy}
      onRotate={(indices, degrees) => session.rotatePages(indices, degrees)}
      onMove={(indices, direction) => session.movePages(indices, direction)}
      onReorder={(from, to) => session.reorderPage(from, to)}
      onDelete={(indices) => session.deletePages(indices)}
      onInsertBlank={(afterIndex) => session.insertBlankPage(afterIndex)}
      onMergePdf={(afterIndex) => session.mergePdf(afterIndex)}
      onExtractPages={(indices) => session.extractPages(indices)}
      onClose={() => (session.pageManagerOpen = false)}
    />
  {:else if isReading && docId}
    {#key docId}
      {const readDocId = untrack(() => docId)}
      {const start = view.place()}
      <PdfReadingView
        {host}
        {view}
        {annotations}
        {ink}
        {images}
        {forms}
        {pageLayers}
        startPage={start.pageIndex}
        onPageMouseDown={handlePageMouseDown}
        {onToggleEditMode}
        onLeave={onLeaveReading}
        {readingWindow}
        onRead={(pageIndex) => handlePageRead(readDocId, start, pageIndex)}
        onEnd={(pageIndex) => handleReadingEnd(readDocId, start, pageIndex)}
      />
    {/key}
  {:else}
    {#if findBarOpen}
      <FindReplaceBar
        bind:this={findBarRef}
        mode="find"
        query={search.query}
        caseSensitive={search.caseSensitive}
        matchCount={search.matchCount}
        activeMatchIndex={search.activeIndex}
        onQueryChange={search.setQuery}
        onToggleCaseSensitive={search.toggleCaseSensitive}
        onPrevious={search.previous}
        onNext={search.next}
        onClose={onCloseFindBar}
      />
    {/if}

    {#if !pageManagerOpen && pages.length > 0}
      <PdfPageNavigator
        currentPage={view.currentPageNumber}
        pageCount={pages.length}
        onGoToPage={(pageNumber) => view.goToPage(pageNumber)}
      />
    {/if}

    <div class="flex flex-1 overflow-hidden">
      {#if bookmarksDrawerOpen}
        <BookmarksDrawer
          bind:this={bookmarksDrawerRef}
          {docId}
          {bookmarks}
          annotations={session.annotations}
          onNavigate={handleNavigateBookmark}
          onAddBookmark={handleAddBookmark}
          onRenameBookmark={(id, title) =>
            session.setBookmarks(renameBookmarkInTree(bookmarks, id, title))}
          onReorderBookmark={(id, direction) =>
            session.setBookmarks(reorderBookmarkInTree(bookmarks, id, direction))}
          onDeleteBookmark={(id) => session.setBookmarks(deleteBookmarkInTree(bookmarks, id))}
          onNavigateAnnotation={(annot) => annotations.goTo(annot)}
          onUpdateAnnotationNote={annotations.setNote}
          onDeleteAnnotation={annotations.delete}
          onClose={onCloseBookmarksDrawer}
        />
      {/if}

      <div class="relative flex min-w-0 flex-1">
      {#if session.annotationStripOpen}
        <PdfAnnotationStrip
          bind:height={stripHeight}
          activeTool={tools.active}
          activeHighlightColor={annotations.highlightColor}
          activeBrushColor={ink.brushColor}
          activeBrushWidth={ink.brushWidth}
          activeBrushOpacity={ink.brushOpacity}
          activeInkColor={ink.penColor}
          activeInkWidth={ink.penWidth}
          hasTextSelection={annotations.hasPendingSelection}
          editTextNoBlocks={textEditing.findsNothingOn(view.visibleLayouts)}
          selectedTextBoxColor={annotations.selectedTextBox?.color ?? null}
          selectedTextBoxFontSize={annotations.selectedTextBox?.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE}
          onSelectPointer={handleSelectPointer}
          onSelectHighlight={(colorHex) => {
            if (colorHex) annotations.highlightColor = colorHex;
            handleSelectMarkup("highlight");
          }}
          onToggleHighlightBrush={() => toggleTool("highlightBrush")}
          onSelectHighlightColor={handleSelectHighlightColor}
          onSelectBrushColor={(colorHex) => ink.pickBrushColor(colorHex)}
          onSelectBrushWidth={(widthPt) => (ink.brushWidth = widthPt)}
          onSelectBrushOpacity={(opacity) => (ink.brushOpacity = clampHighlightBrushOpacity(opacity))}
          onSelectUnderline={() => handleSelectMarkup("underline")}
          onSelectStrikethrough={() => handleSelectMarkup("strikethrough")}
          onTogglePinNote={() => toggleTool("note")}
          onToggleTextBox={() => toggleTool("textBox")}
          onSelectTextBoxColor={(colorHex) => {
            const textBox = annotations.selectedTextBox;
            if (textBox) annotations.recolor(textBox.id, colorHex);
          }}
          onSelectTextBoxFontSize={(fontSizePt) => {
            const textBox = annotations.selectedTextBox;
            if (textBox) annotations.setFontSize(textBox.id, fontSizePt);
          }}
          onToggleInk={() => toggleTool("ink")}
          onSelectInkColor={(colorHex) => (ink.penColor = colorHex)}
          onSelectInkWidth={(widthPt) => (ink.penWidth = widthPt)}
          onToggleEditText={() => toggleTool("editText")}
          onInsertImage={() => void images.insert()}
        />
      {/if}
      <div
        bind:this={view.scrollContainer}
        data-testid="pdf-scroll-container"
        onscroll={view.handleScroll}
        onmouseup={handlePageMouseUp}
        onclick={handleBackdropClick}
        role="presentation"
        style={`padding-top: ${view.topInset}px;`}
        class="relative flex-1 overflow-auto"
      >
      <div
        class="relative mx-auto"
        style={`height: ${view.layout.totalHeight}px; width: ${view.stageWidth}px;`}
      >
        {#each view.visiblePages as item (item.layout.pageIndex)}
          <div
            data-testid="pdf-page"
            data-page-index={item.layout.pageIndex}
            onmousedown={(e) => handlePageMouseDown(e, item.layout.pageIndex)}
            onclick={(e) => handlePageClick(e, item.layout.pageIndex)}
            role="presentation"
            style={`top: ${item.layout.top}px; left: 50%; transform: translateX(-50%); width: ${item.layout.width}px; height: ${item.layout.height}px;`}
            class={`absolute overflow-visible bg-white shadow-sm ring-1 ring-black/10 dark:ring-black/40 ${
              tools.active === "highlightBrush"
                ? "cursor-highlighter select-none"
                : tools.active === "highlight"
                  ? "cursor-highlighter"
                  : tools.active === "ink"
                    ? "cursor-fountain-pen select-none"
                    : tools.active === "note" || tools.active === "textBox"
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

            {@render pageLayers(item.layout)}
          </div>
        {/each}
      </div>
      </div>
      </div>
    </div>
  {/if}
</div>
