<script lang="ts">
  import { tick } from "svelte";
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
  import { bookmarkDestinationToScrollTop } from "../lib/pdfViewport";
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
  import PdfSearchLayer from "./PdfSearchLayer.svelte";
  import PdfTextBlockLayer from "./PdfTextBlockLayer.svelte";
  import PdfTextLayer from "./PdfTextLayer.svelte";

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
  const locked = $derived(session.locked);
  const incorrectPassword = $derived(session.incorrectPassword);
  const passwordAttemptSeq = $derived(session.passwordAttemptSeq);
  const annotationStripOpen = $derived(session.annotationStripOpen);
  const pageManagerOpen = $derived(session.pageManagerOpen);
  const pageOperationBusy = $derived(session.pageOperationBusy);

  function onClosePageManager() {
    session.pageManagerOpen = false;
  }
  function onBookmarksChange(next: PdfBookmarkItem[]) {
    session.setBookmarks(next);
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

  let findBarRef = $state<FindReplaceBar | null>(null);
  let bookmarksDrawerRef = $state<BookmarksDrawer | null>(null);
  let passwordInputEl = $state<HTMLInputElement | null>(null);
  let passwordValue = $state("");
  let unlocking = $state(false);

  let lastDocId: string | null = null;
  let lastPagesVersion = 0;
  let lastLockedPath: string | null = null;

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
    view.fitWidth();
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

  /** Commits what the user is typing on the pages, except in form fields. */
  function commitPageTyping(): Promise<void> {
    annotations.commitText();
    return textEditing.commit();
  }

  function finishForAnotherTool() {
    void commitPageTyping();
    annotations.forgetPendingSelection();
    annotations.deselect();
    images.selectedId = null;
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

  function handleCloseStrip() {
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

  function clearPageSelection() {
    if (annotations.hasSelected) annotations.clearSelection();
    images.selectedId = null;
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
      else if (images.selectedId !== null) images.selectedId = null;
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
    else if (images.selectedId !== null) images.delete(images.selectedId);
    else return;
    event.preventDefault();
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

  // Created after the effects above, so that its own ones find the state already reset.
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
  );
  const annotations = new PdfAnnotationEditing(host, view, tools, windowDrag);
  const ink = new PdfInkDrawing(host, tools, windowDrag);
  const textEditing = new PdfTextEditing(host, tools);
  const images = new PdfImageEditing(host, {
    view,
    tools,
    windowDrag,
    commitTyping: commitPageTyping,
    onSelect: () => {
      session.annotationStripOpen = true;
      annotations.deselect();
    },
    onError: (message) => onError(message),
  });
  const forms = new PdfFormFilling(host);
  const search = new PdfSearch(host, view, () => findBarOpen);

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
</script>

<svelte:window onkeydown={handleViewerKeydown} />

<div
  data-testid="pdf-viewer-viewport"
  data-zoom={view.zoom}
  onwheel={view.handleWheel}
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

    {#if annotationStripOpen}
      <PdfAnnotationStrip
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
        onSelectBrushColor={(colorHex) => (ink.brushColor = colorHex)}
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
        onClose={handleCloseStrip}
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
          onRenameBookmark={handleRenameBookmark}
          onReorderBookmark={handleReorderBookmark}
          onDeleteBookmark={handleDeleteBookmark}
          onNavigateAnnotation={(annot) => annotations.goTo(annot)}
          onUpdateAnnotationNote={annotations.setNote}
          onDeleteAnnotation={annotations.delete}
          onClose={onCloseBookmarksDrawer}
        />
      {/if}

      <div
        bind:this={view.scrollContainer}
        data-testid="pdf-scroll-container"
        onscroll={view.handleScroll}
        onmouseup={handlePageMouseUp}
        onclick={handleBackdropClick}
        role="presentation"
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

            <PdfTextLayer
              spans={item.textSpans}
              pageWidth={item.layout.width}
              pageHeight={item.layout.height}
            />

            <PdfInkLayer
              {annotations}
              {ink}
              layout={item.layout}
              scale={view.scale(item.layout)}
              clickThrough={tools.worksOnPage}
            />
            <PdfAnnotationLayer
              {annotations}
              pageIndex={item.layout.pageIndex}
              scale={view.scale(item.layout)}
              clickThrough={tools.worksOnPage}
            />
            <PdfAnnotationPopover {annotations} pageIndex={item.layout.pageIndex} />
            <PdfSearchLayer {search} pageIndex={item.layout.pageIndex} />

            <PdfTextBlockLayer {textEditing} pageIndex={item.layout.pageIndex} />

            <PdfImageLayer
              {images}
              pageIndex={item.layout.pageIndex}
              pageWidth={item.layout.width}
              pageHeight={item.layout.height}
              clickThrough={tools.worksOnPage}
            />

            <PdfFormLayer
              {forms}
              pageIndex={item.layout.pageIndex}
              {docId}
              clickThrough={tools.worksOnPage}
            />
          </div>
        {/each}
      </div>
      </div>
    </div>
  {/if}
</div>
