<script lang="ts">
  import { onDestroy, onMount, type Snippet, tick, untrack } from "svelte";
  import type { PdfAnnotationEditing } from "../lib/pdfAnnotationEditing.svelte";
  import { spineShadeCss } from "../lib/pdfBook";
  import type { PdfFormFilling } from "../lib/pdfFormFilling.svelte";
  import type { PdfImageEditing } from "../lib/pdfImageEditing.svelte";
  import type { PdfPageView } from "../lib/pdfPageView.svelte";
  import { PdfReading } from "../lib/pdfReading.svelte";
  import { lastSpread, pagesOfSpread, spreadLabel, type SpreadSide } from "../lib/pdfSpreads";
  import type { PdfTools } from "../lib/pdfTools.svelte";
  import type { PdfViewerHost } from "../lib/pdfViewerHost";
  import type { PdfPageLayout } from "../lib/pdfViewport";
  import type { ReadingWindow } from "../lib/readingMode.svelte";

  /** Reading Mode: the PDF Document as an open book that fills the screen or the window. */
  interface Props {
    host: PdfViewerHost;
    view: PdfPageView;
    tools: PdfTools;
    annotations: PdfAnnotationEditing;
    images: PdfImageEditing;
    forms: PdfFormFilling;
    /** What lies above the picture of a page. */
    pageLayers: Snippet<[PdfPageLayout]>;
    startPage: number;
    onPageMouseDown: (event: MouseEvent, pageIndex: number) => void;
    onPageClick: (event: MouseEvent, pageIndex: number) => void;
    onMouseUp: () => void;
    onBackdropClick: (event: MouseEvent) => void;
    onSelectPointer: () => void;
    onSelectHighlight: () => void;
    onToggleNote: () => void;
    onToggleEditMode: () => void;
    onLeave: () => void;
    readingWindow: ReadingWindow;
    /** Reading Mode is over, and the user was on this page. */
    onEnd: (pageIndex: number) => void;
  }

  let {
    host,
    view,
    tools,
    annotations,
    images,
    forms,
    pageLayers,
    startPage,
    onPageMouseDown,
    onPageClick,
    onMouseUp,
    onBackdropClick,
    onSelectPointer,
    onSelectHighlight,
    onToggleNote,
    onToggleEditMode,
    onLeave,
    readingWindow,
    onEnd,
  }: Props = $props();

  const TIP_STORAGE_KEY = "jazzdocs.seenReadingModeTip";
  const TOAST_MS = 3000;
  const QUIET_AFTER_MS = 2600;
  const SIDES: SpreadSide[] = ["left", "right"];
  /** Shortcuts that go on to the rest of the app. The others have nothing to act on here. */
  const PASSED_ON = ["s", "z", "y", "w", "c"];
  const TYPING = ["a", "c", "v", "x", "z", "y"];

  const reading = untrack(() => new PdfReading(host, { annotations, images, forms }, startPage));

  let root = $state<HTMLElement | null>(null);
  let pageInput = $state<HTMLInputElement | null>(null);
  let isTipOpen = $state(false);
  let isToastShown = $state(false);
  let isQuiet = $state(false);
  let isChoosingPage = $state(false);
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const isEditing = $derived(host.session.annotationStripOpen);
  const shownSpread = $derived(pagesOfSpread(reading.spread, reading.pageCount));
  const label = $derived(spreadLabel(reading.destination, reading.pageCount));
  const last = $derived(lastSpread(reading.pageCount));

  /** The pages below look thicker, the more there are. */
  function thickness(side: SpreadSide): number {
    const spreads = side === "left" ? reading.spread : last - reading.spread;
    return last > 0 ? Math.round((spreads / last) * 7) : 0;
  }

  function layoutOf(pageIndex: number): PdfPageLayout {
    const { top, width, height } = reading.pageBox(pageIndex);
    return { pageIndex, top, width, height };
  }

  $effect(() => {
    if (!root) return;
    const { left, right } = shownSpread;
    const shown = isEditing ? [left, right].filter((page) => page !== null) : [];
    const container = root;
    void host.session.pagesVersion;
    untrack(() => view.lendTo(container, shown));
  });

  onMount(() => {
    const element = root;
    if (!element) return;
    const measure = () => reading.resize(window.innerWidth, window.innerHeight);
    measure();
    window.addEventListener("resize", measure);
    // Not passive, so that zooming never zooms the whole app.
    element.addEventListener("wheel", handleWheel, { passive: false });
    element.focus({ preventScroll: true });
    greet();
    wake();
    return () => {
      window.removeEventListener("resize", measure);
      element.removeEventListener("wheel", handleWheel);
      if (quietTimer) clearTimeout(quietTimer);
      if (toastTimer) clearTimeout(toastTimer);
    };
  });

  onDestroy(() => onEnd(reading.firstPage));

  function greet() {
    try {
      isTipOpen = window.localStorage.getItem(TIP_STORAGE_KEY) !== "1";
    } catch {
      // Without a stored choice, the card would come back every time.
    }
    if (isTipOpen) return;
    isToastShown = true;
    toastTimer = setTimeout(() => (isToastShown = false), TOAST_MS);
  }

  function closeTip() {
    isTipOpen = false;
    try {
      window.localStorage.setItem(TIP_STORAGE_KEY, "1");
    } catch {
      // Then the card shows again next time.
    }
    root?.focus({ preventScroll: true });
  }

  function wake() {
    if (isQuiet) isQuiet = false;
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => (isQuiet = true), QUIET_AFTER_MS);
  }

  // Dragging

  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; zoom: number } | null = null;

  function pinchState() {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return null;
    return {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    };
  }

  function isControl(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest("[data-reading-control]") !== null;
  }

  function handlePointerDown(event: PointerEvent) {
    wake();
    if (event.button !== 0 || isControl(event.target)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const started = pinchState();
    if (started) {
      reading.endDrag(event.timeStamp);
      pinch = { distance: started.distance, zoom: reading.zoom };
      return;
    }
    // In Edit Mode, a drag belongs to the page.
    if (isEditing) return;
    root?.setPointerCapture?.(event.pointerId);
    reading.startDrag(event.clientX, event.clientY);
  }

  function handlePointerMove(event: PointerEvent) {
    wake();
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const now = pinchState();
    if (pinch && now) reading.zoomTo((pinch.zoom * now.distance) / pinch.distance, now.x, now.y);
    else reading.moveDrag(event.clientX, event.clientY, event.timeStamp);
  }

  function handlePointerEnd(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size < 2) pinch = null;
    reading.endDrag(event.timeStamp);
  }

  function handleWheel(event: WheelEvent) {
    // The page area behind the book must neither scroll nor zoom.
    event.preventDefault();
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey) {
      reading.zoomTo(reading.zoom * Math.exp(-event.deltaY * 0.0022), event.clientX, event.clientY);
    } else {
      reading.panBy(-event.deltaX, -event.deltaY);
    }
  }

  // Keys

  function isTyping(target: EventTarget | null): boolean {
    return target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
  }

  function closeSomething(): boolean {
    if (isChoosingPage) isChoosingPage = false;
    else if (annotations.hasSelected) annotations.clearSelection();
    else if (isTipOpen) closeTip();
    else return false;
    root?.focus({ preventScroll: true });
    return true;
  }

  /** Runs before the shortcuts of the app, which act on what lies behind the book. */
  function handleKeydown(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    const take = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (key === "escape") {
      take();
      if (!closeSomething()) onLeave();
      return;
    }
    if (key === "f11") {
      take();
      readingWindow.toggleFullscreen();
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      if (event.shiftKey && (key === "a" || key === "r")) return;
      if (isTyping(event.target) && TYPING.includes(key)) return;
      if (!event.shiftKey && key === "0") reading.zoomTo(1);
      else if (key === "=" || key === "+") reading.zoomTo(reading.zoom * 1.2);
      else if (key === "-") reading.zoomTo(reading.zoom / 1.2);
      else if (PASSED_ON.includes(key)) return;
      take();
      return;
    }
    if (/^f\d+$/.test(key)) {
      take();
      return;
    }
    if (isTyping(event.target) || event.altKey) return;
    if (key === "enter" && isTipOpen) {
      take();
      closeTip();
      return;
    }
    const isOnButton = event.target instanceof HTMLButtonElement;
    if (key === "arrowright" || key === "pagedown" || (key === " " && !isOnButton)) {
      take();
      turn(1);
    } else if (key === "arrowleft" || key === "pageup") {
      take();
      turn(-1);
    }
  }

  function turn(direction: 1 | -1) {
    annotations.clearSelection();
    reading.step(direction);
  }

  $effect(() => {
    window.addEventListener("keydown", handleKeydown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeydown, { capture: true });
  });

  // Going to a page

  async function choosePage() {
    annotations.clearSelection();
    isChoosingPage = true;
    await tick();
    pageInput?.focus();
    pageInput?.select();
  }

  function goToTypedPage(event: SubmitEvent) {
    event.preventDefault();
    const typed = Number.parseInt(pageInput?.value.trim() ?? "", 10);
    isChoosingPage = false;
    root?.focus({ preventScroll: true });
    if (Number.isFinite(typed)) reading.goToPage(typed);
  }
</script>

{#snippet windowButton(name: string, sign: string, use: () => void)}
  <button
    type="button"
    aria-label={name}
    title={name}
    onclick={use}
    class="h-7 min-w-8 rounded-md px-2 text-xs text-white/65 hover:bg-white/15 hover:text-white"
  >
    {sign}
  </button>
{/snippet}

{#snippet key(name: string)}
  <kbd class="rounded-md bg-white/15 px-1.5 py-0.5 font-sans text-[11px] font-semibold">{name}</kbd>
{/snippet}

<div
  bind:this={root}
  data-testid="reading-mode"
  data-turning={reading.isTurning}
  role="application"
  aria-label="Reading Mode"
  tabindex="-1"
  onpointerdown={handlePointerDown}
  onpointermove={handlePointerMove}
  onpointerup={handlePointerEnd}
  onpointercancel={handlePointerEnd}
  onmouseup={() => {
    if (isEditing) onMouseUp();
  }}
  onclick={(event) => {
    if (isEditing && !isControl(event.target)) onBackdropClick(event);
  }}
  class={`fixed inset-0 z-[70] touch-none overflow-hidden text-[13px] text-zinc-100 outline-none ${
    isEditing
      ? ""
      : `select-none ${reading.isDragging ? "cursor-grabbing" : isQuiet ? "cursor-none" : "cursor-grab"}`
  }`}
  style="background: radial-gradient(120% 90% at 50% 38%, #3a3b40 0%, #232428 52%, #151619 100%);"
>
  <div
    bind:this={reading.book}
    class="absolute left-1/2 top-1/2 h-0 w-0"
    style:transform={`translate(${reading.pan.x + reading.shift}px, ${reading.pan.y}px)`}
  >
    {#each SIDES as side (side)}
      {const pageIndex = $derived(shownSpread[side])}
      {const isRight = $derived(side === "right")}
      {const edge = $derived(thickness(side))}
      <div
        style:left={`${isRight ? 0 : -reading.paper.width}px`}
        style:top={`${-reading.paper.height / 2}px`}
        style:width={`${reading.paper.width}px`}
        style:height={`${reading.paper.height}px`}
        class="absolute"
      >
        <div
          aria-hidden="true"
          style:opacity={reading.presence(side)}
          class="pointer-events-none absolute inset-0 rounded-[2px]"
          style:box-shadow="0 2px 6px rgba(0,0,0,.35), 0 22px 60px rgba(0,0,0,.45)"
        ></div>
        <div
          aria-hidden="true"
          style:opacity={reading.presence(side)}
          style:width={`${edge}px`}
          style:left={isRight ? "100%" : `${-edge}px`}
          class="pointer-events-none absolute inset-y-[2px] rounded-[1px]"
          style:background="repeating-linear-gradient(90deg, #e9e6df 0 1px, #bdb9b0 1px 2px)"
        ></div>
        {#if pageIndex !== null}
          {const box = $derived(reading.pageBox(pageIndex))}
          {const url = $derived(reading.pictureUrl(pageIndex))}
          <div class={["absolute inset-0 bg-white", reading.isCovered && "invisible"]}>
            <div
              data-testid="pdf-page"
              data-page-index={pageIndex}
              role="presentation"
              onmousedown={(event) => {
                if (isEditing) onPageMouseDown(event, pageIndex);
              }}
              onclick={(event) => {
                if (isEditing) onPageClick(event, pageIndex);
              }}
              style:left={`${box.left}px`}
              style:top={`${box.top}px`}
              style:width={`${box.width}px`}
              style:height={`${box.height}px`}
              style:opacity={reading.fade.opacity}
              style:transform={reading.isTurning && !reading.isCovered
                ? `translateX(${reading.fade.offset}px)`
                : undefined}
              class={`absolute ${
                isEditing
                  ? tools.active === "highlight"
                    ? "cursor-highlighter"
                    : tools.active === "note"
                      ? "cursor-crosshair select-none"
                      : ""
                  : "pointer-events-none"
              }`}
            >
              {#if url}
                <img
                  src={url}
                  data-page={pageIndex}
                  alt={`Page ${pageIndex + 1} of ${reading.pageCount}`}
                  draggable="false"
                  class="block h-full w-full select-none"
                />
              {/if}
              <div class="contents" inert={!isEditing}>
                {@render pageLayers(layoutOf(pageIndex))}
              </div>
            </div>
            <div
              aria-hidden="true"
              style:background={spineShadeCss(side)}
              class="pointer-events-none absolute inset-0 z-10"
            ></div>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <canvas
    bind:this={reading.canvas}
    aria-hidden="true"
    class={[
      "pointer-events-none absolute inset-0 h-full w-full",
      !reading.isCovered && "invisible",
    ]}
  ></canvas>

  {#if !readingWindow.isFullscreen}
    <!-- The titlebar is hidden, so this is where the user takes the window. -->
    <div
      data-reading-control
      data-tauri-drag-region
      data-testid="reading-drag-strip"
      class="absolute inset-x-0 top-0 z-30 h-6 cursor-default"
    ></div>
  {/if}
  <div
    data-reading-control
    role="group"
    aria-label="Window"
    class={`absolute right-2 top-1.5 z-40 flex cursor-default rounded-lg bg-black/25 transition-opacity duration-300 ${
      isQuiet ? "opacity-0 focus-within:opacity-100" : ""
    }`}
  >
    {#if readingWindow.isFullscreen}
      {@render windowButton("Read in a window (F11)", "\u2750", readingWindow.toggleFullscreen)}
    {:else}
      {@render windowButton("Read in full screen (F11)", "\u26F6", readingWindow.toggleFullscreen)}
      {@render windowButton("Minimize", "\u2212", readingWindow.minimize)}
      {@render windowButton("Maximize", "\u25A1", readingWindow.toggleMaximize)}
      {@render windowButton("Close", "\u2715", readingWindow.close)}
    {/if}
  </div>

  <div
    data-reading-control
    class={`absolute bottom-4 left-5 z-40 transition-opacity duration-300 ${
      isQuiet && !isChoosingPage ? "opacity-0 focus-within:opacity-100" : ""
    }`}
  >
    {#if isChoosingPage}
      <form
        onsubmit={goToTypedPage}
        class="flex cursor-default items-center gap-2 rounded-xl border border-white/10 bg-zinc-800/90 px-3 py-1.5 shadow-xl"
      >
        <label for="reading-page-number">Go to page</label>
        <input
          bind:this={pageInput}
          id="reading-page-number"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          value={(shownSpread.left ?? shownSpread.right ?? 0) + 1}
          onblur={() => (isChoosingPage = false)}
          class="w-14 rounded-md bg-white/15 px-2 py-1 text-center tabular-nums text-white outline-none focus:ring-1 focus:ring-white/60"
        />
        <span class="tabular-nums text-zinc-400">of {reading.pageCount}</span>
      </form>
    {:else}
      <button
        type="button"
        data-testid="reading-page-label"
        title="Go to a page"
        onclick={() => void choosePage()}
        class="rounded-lg px-2 py-1 tabular-nums text-white/65 hover:bg-white/10 hover:text-white"
      >
        {label}
      </button>
    {/if}
  </div>

  {#if isEditing}
    <div
      data-reading-control
      data-testid="reading-tools"
      role="toolbar"
      aria-label="Edit Mode"
      class="absolute left-1/2 top-3.5 z-40 flex -translate-x-1/2 cursor-default select-none items-center gap-1 rounded-xl border border-white/10 bg-zinc-800/90 p-1 shadow-xl"
    >
      {#each [{ name: "Select", isActive: tools.active === "select", use: onSelectPointer }, { name: "Highlight", isActive: tools.active === "highlight", use: onSelectHighlight }, { name: "Note", isActive: tools.active === "note", use: onToggleNote }] as tool (tool.name)}
        <button
          type="button"
          aria-pressed={tool.isActive}
          onmousedown={(event) => event.preventDefault()}
          onclick={tool.use}
          class={`rounded-lg px-3 py-1.5 ${
            tool.isActive ? "bg-zinc-100 font-semibold text-zinc-900" : "hover:bg-white/10"
          }`}
        >
          {tool.name}
        </button>
      {/each}
      <button
        type="button"
        aria-label="Leave Edit Mode"
        onclick={onToggleEditMode}
        class="ml-1 flex items-center gap-2 rounded-lg px-3 py-1.5 hover:bg-white/10"
      >
        Done {@render key("Ctrl+Shift+A")}
      </button>
    </div>
  {/if}

  <div
    role="status"
    class={`pointer-events-none absolute left-1/2 top-5 z-40 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-800/90 px-4 py-2 shadow-xl transition-opacity duration-300 ${
      isToastShown && !isEditing ? "" : "invisible opacity-0"
    }`}
  >
    {#if isToastShown}
      Press {@render key("Esc")} to exit {readingWindow.isFullscreen ? "full screen" : "Reading Mode"}
    {/if}
  </div>

  {#if isTipOpen}
    <div
      data-reading-control
      data-testid="reading-mode-tip"
      role="dialog"
      aria-label="How Reading Mode works"
      class="absolute left-1/2 top-1/2 z-50 w-[22rem] -translate-x-1/2 -translate-y-1/2 cursor-default select-none rounded-2xl border border-white/10 bg-zinc-800/95 px-6 pb-5 pt-5 text-center shadow-2xl"
    >
      <h2 class="mb-3 text-[17px] font-semibold">Reading Mode</h2>
      <dl class="mb-5 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5 text-left">
        <dt class="text-right">Drag, or {@render key("←")} {@render key("→")}</dt>
        <dd class="text-zinc-300">Turn the page</dd>
        <dt class="text-right">{@render key("Ctrl")} + wheel</dt>
        <dd class="text-zinc-300">Zoom, then drag to move</dd>
        <dt class="text-right">{@render key("Ctrl+Shift+A")}</dt>
        <dd class="text-zinc-300">Edit Mode, to highlight and add Notes</dd>
        <dt class="text-right">{@render key("F11")}</dt>
        <dd class="text-zinc-300">Full screen or window</dd>
        <dt class="text-right">{@render key("Esc")}</dt>
        <dd class="text-zinc-300">Exit</dd>
      </dl>
      <button
        type="button"
        onclick={closeTip}
        class="rounded-lg bg-zinc-100 px-5 py-1.5 font-semibold text-zinc-900 hover:bg-white"
      >
        Got it
      </button>
    </div>
  {/if}
</div>
