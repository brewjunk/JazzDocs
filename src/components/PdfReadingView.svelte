<script lang="ts">
  import { onDestroy, onMount, type Snippet, tick, untrack } from "svelte";
  import type { PdfAnnotationEditing } from "../lib/pdfAnnotationEditing.svelte";
  import {
    clampHighlightBrushOpacity,
    FLUORESCENT_PALETTE,
    MAX_HIGHLIGHT_BRUSH_OPACITY,
    MAX_HIGHLIGHT_BRUSH_WIDTH,
    MIN_HIGHLIGHT_BRUSH_OPACITY,
    MIN_HIGHLIGHT_BRUSH_WIDTH,
    sameHexColor,
  } from "../lib/pdfAnnotations";
  import { spineShadeCss } from "../lib/pdfBook";
  import type { PdfErasing } from "../lib/pdfErasing.svelte";
  import type { PdfFormFilling } from "../lib/pdfFormFilling.svelte";
  import type { PdfImageEditing } from "../lib/pdfImageEditing.svelte";
  import type { PdfInkDrawing } from "../lib/pdfInkDrawing.svelte";
  import type { PdfPageView } from "../lib/pdfPageView.svelte";
  import { PdfReading } from "../lib/pdfReading.svelte";
  import { lastSpread, pagesOfSpread, spreadLabel, type SpreadSide } from "../lib/pdfSpreads";
  import type { PdfViewerHost } from "../lib/pdfViewerHost";
  import type { PdfPageLayout } from "../lib/pdfViewport";
  import type { ReadingWindow } from "../lib/readingMode.svelte";
  import PdfToolIcon from "./PdfToolIcon.svelte";

  /** Reading Mode: the PDF Document as an open book that fills the screen or the window. */
  interface Props {
    host: PdfViewerHost;
    view: PdfPageView;
    annotations: PdfAnnotationEditing;
    ink: PdfInkDrawing;
    eraser: PdfErasing;
    images: PdfImageEditing;
    forms: PdfFormFilling;
    /** What lies above the picture of a page. */
    pageLayers: Snippet<[PdfPageLayout]>;
    onPageMouseDown: (event: MouseEvent, pageIndex: number) => void;
    onToggleEditMode: () => void;
    onLeave: () => void;
    readingWindow: ReadingWindow;
    /** Reading Mode is over, and the user was on this page. */
    onEnd: (pageIndex: number) => void;
  }

  let {
    host,
    view,
    annotations,
    ink,
    eraser,
    images,
    forms,
    pageLayers,
    onPageMouseDown,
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

  const reading = untrack(() => {
    const startPage = Math.max(0, view.currentPageNumber - 1);
    return new PdfReading(host, { annotations, images, forms }, startPage);
  });

  let root = $state<HTMLElement | null>(null);
  let pageInput = $state<HTMLInputElement | null>(null);
  let isTipOpen = $state(false);
  let isToastShown = $state(false);
  let isQuiet = $state(false);
  let isChoosingPage = $state(false);
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  /** Edit Mode only has the Highlight Brush and its eraser here. */
  const isHighlighting = $derived(host.session.annotationStripOpen);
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
    if (isHighlighting && !ink.isBrush && !eraser.isActive) {
      untrack(() => ink.takeFluorescentBrush());
    }
  });

  onMount(() => {
    view.lend();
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

  $effect(() => {
    const { firstPage } = reading;
    untrack(() => view.pageRead(firstPage));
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
    // The brush paints with a drag.
    if (isHighlighting) return;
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
      reading.step(1, event.repeat);
    } else if (key === "arrowleft" || key === "pageup") {
      take();
      reading.step(-1, event.repeat);
    }
  }

  $effect(() => {
    window.addEventListener("keydown", handleKeydown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeydown, { capture: true });
  });

  // The Highlight Brush

  function pickColor(color: string) {
    ink.pickBrushColor(color);
    ink.takeFluorescentBrush();
  }

  function toggleEraser() {
    if (eraser.isActive) ink.takeFluorescentBrush();
    else eraser.take();
  }

  // Going to a page

  async function choosePage() {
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

{#snippet slider(
  name: string,
  value: number,
  [min, max, step]: [number, number, number],
  unit: string,
  onChange: (value: number) => void,
)}
  <label class={["flex items-center gap-3", eraser.isActive && "opacity-40"]}>
    <span class="w-12 text-white/75">{name}</span>
    <!-- Letting go gives the arrow keys back to the pages. -->
    <input
      type="range"
      aria-label={`Brush ${name.toLowerCase()}`}
      aria-valuetext={`${value}${unit}`}
      {min}
      {max}
      {step}
      {value}
      disabled={eraser.isActive}
      oninput={(event) => onChange(event.currentTarget.valueAsNumber)}
      onpointerup={() => root?.focus({ preventScroll: true })}
      class="h-1.5 min-w-0 flex-1 cursor-pointer accent-zinc-100 disabled:cursor-default"
    />
    <span class="w-10 text-right tabular-nums text-white/75">{value}{unit}</span>
  </label>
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
  class={`fixed inset-0 z-[70] touch-none select-none overflow-hidden text-[13px] text-zinc-100 outline-none ${
    isHighlighting
      ? ""
      : reading.isDragging
        ? "cursor-grabbing"
        : isQuiet
          ? "cursor-none"
          : "cursor-grab"
  }`}
  style="background: radial-gradient(120% 90% at 50% 38%, #3a3b40 0%, #232428 52%, #151619 100%);"
>
  <div
    bind:this={reading.book}
    data-testid="reading-book"
    class="absolute left-0 top-0 h-0 w-0"
    style:opacity={reading.fade.book}
    style:transform={`translate(${reading.origin.x}px, ${reading.origin.y}px)`}
  >
    {#each SIDES as side (side)}
      {const pageIndex = $derived(shownSpread[side])}
      {const isRight = $derived(side === "right")}
      {const edge = $derived(thickness(side))}
      <div
        style:left={`${isRight ? 0 : -reading.paper.width}px`}
        style:top="0"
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
          <!-- Above the shadows of both sides, or the right page would darken the left one. -->
          <div class={["absolute inset-0 z-10 bg-white", reading.isCovered && "invisible"]}>
            <div
              data-testid="pdf-page"
              data-page-index={pageIndex}
              role="presentation"
              onmousedown={(event) => {
                if (isHighlighting) onPageMouseDown(event, pageIndex);
              }}
              style:left={`${box.left}px`}
              style:top={`${box.top}px`}
              style:width={`${box.width}px`}
              style:height={`${box.height}px`}
              style:opacity={reading.fade.pages}
              class={`absolute ${
                !isHighlighting
                  ? "pointer-events-none"
                  : eraser.isActive
                    ? "cursor-eraser"
                    : "cursor-highlighter"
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
              <div class="contents" inert>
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
    <button
      type="button"
      aria-label="Exit Reading Mode"
      title="Exit Reading Mode (Esc)"
      onclick={onLeave}
      class="flex h-7 min-w-8 items-center justify-center rounded-md px-2 text-white/80 hover:bg-white/15 hover:text-white"
    >
      <svg
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="h-4 w-4"
      >
        <path d="M10 5.5C8.5 4 6 3.5 2.5 3.5v11.5c3.5 0 6 .5 7.5 2 1.5-1.5 4-2 7.5-2V3.5c-3.5 0-6 .5-7.5 2zM10 5.5V17" />
      </svg>
    </button>
    {#if readingWindow.isFullscreen}
      <button
        type="button"
        title="Read in a window (F11)"
        onclick={readingWindow.toggleFullscreen}
        class="h-7 rounded-md px-3 text-xs font-medium text-white/80 hover:bg-white/15 hover:text-white"
      >
        Windowed Reading Mode
      </button>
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

  {#if isHighlighting}
    <div
      data-reading-control
      data-testid="reading-tools"
      role="toolbar"
      aria-label="Highlight Brush"
      class="absolute left-1/2 top-3.5 z-40 flex -translate-x-1/2 cursor-default flex-col gap-1 rounded-xl border border-white/10 bg-zinc-800/90 p-1 shadow-xl"
    >
      <div class="flex items-center gap-2 pl-2">
        <span>Highlight Brush</span>
        <div role="group" aria-label="Brush colors" class="flex items-center gap-2 px-1">
          {#each FLUORESCENT_PALETTE as swatch (swatch.id)}
            {const isActive = $derived(ink.isBrush && sameHexColor(swatch.hex, ink.brushColor))}
            <button
              type="button"
              aria-label={`Brush color ${swatch.name}`}
              aria-pressed={isActive}
              title={swatch.name}
              onclick={() => pickColor(swatch.hex)}
              style:background-color={swatch.hex}
              class={`h-5 w-5 rounded-full ${
                isActive
                  ? "ring-2 ring-white ring-offset-2 ring-offset-zinc-800"
                  : "ring-1 ring-black/30 hover:scale-110"
              }`}
            ></button>
          {/each}
        </div>
        <button
          type="button"
          aria-label="Eraser"
          aria-pressed={eraser.isActive}
          title="Eraser"
          onclick={toggleEraser}
          class={`rounded-lg p-1.5 ${
            eraser.isActive ? "bg-white/90 text-zinc-900" : "hover:bg-white/10"
          }`}
        >
          <PdfToolIcon name="eraser" />
        </button>
        <button
          type="button"
          aria-label="Put down the Highlight Brush"
          onclick={onToggleEditMode}
          class="flex items-center gap-2 rounded-lg px-3 py-1.5 hover:bg-white/10"
        >
          Done {@render key("Ctrl+Shift+A")}
        </button>
      </div>
      <div class="flex flex-col gap-1.5 px-2 pb-1.5">
        {@render slider(
          "Size",
          ink.brushWidth,
          [MIN_HIGHLIGHT_BRUSH_WIDTH, MAX_HIGHLIGHT_BRUSH_WIDTH, 1],
          " pt",
          (width) => (ink.brushWidth = width),
        )}
        {@render slider(
          "Opacity",
          Math.round(ink.brushOpacity * 100),
          [
            Math.round(MIN_HIGHLIGHT_BRUSH_OPACITY * 100),
            Math.round(MAX_HIGHLIGHT_BRUSH_OPACITY * 100),
            1,
          ],
          "%",
          (percent) => (ink.brushOpacity = clampHighlightBrushOpacity(percent / 100)),
        )}
      </div>
    </div>
  {/if}

  <div
    role="status"
    class={`pointer-events-none absolute left-1/2 top-5 z-40 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-800/90 px-4 py-2 shadow-xl transition-opacity duration-300 ${
      isToastShown && !isHighlighting ? "" : "invisible opacity-0"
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
        <dd class="text-zinc-300">Highlight Brush and its eraser</dd>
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
