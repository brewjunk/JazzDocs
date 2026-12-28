import { onDestroy } from "svelte";
import type { PdfNormalizedRect } from "./ipc";

/** The page that an event handler's element is on. */
export function pageElementOf(event: Event): HTMLElement | null {
  const el = event.currentTarget as HTMLElement | null;
  return el?.closest<HTMLElement>('[data-testid="pdf-page"]') ?? null;
}

/**
 * Follows the mouse until the button is released, even outside the page. The features share one,
 * because there is only one mouse. Create it while the viewer component initializes.
 */
export class WindowDrag {
  private stopListening: (() => void) | null = null;
  private drop: (() => void) | null = null;

  constructor() {
    onDestroy(() => this.cancel());
  }

  start(onMove: (event: MouseEvent) => void, onUp: () => void): void {
    this.cancel();
    const handleUp = () => this.finish();
    this.drop = onUp;
    this.stopListening = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", handleUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", handleUp);
  }

  /** Ends the drag here, as if the user had released the button. */
  finish(): void {
    const { drop } = this;
    this.cancel();
    drop?.();
  }

  cancel(): void {
    this.stopListening?.();
    this.stopListening = null;
    this.drop = null;
  }
}

export type PdfBoxDragMode = "move" | "resize";

export interface PdfBoxDragOptions {
  /** Keeps a moved box on the page. */
  clampMove: (rect: PdfNormalizedRect) => PdfNormalizedRect;
  /** Keeps a resized box on the page and large enough. */
  clampResize: (origin: PdfNormalizedRect, width: number, height: number) => PdfNormalizedRect;
  /** The user let go of the box. */
  onDrop: (id: string, rect: PdfNormalizedRect) => void;
}

/** Moving and resizing the boxes of one feature. A box only changes when the user lets it go. */
export class PdfBoxDrag {
  private readonly windowDrag: WindowDrag;
  private readonly options: PdfBoxDragOptions;
  private current = $state<{ id: string; rect: PdfNormalizedRect } | null>(null);

  constructor(windowDrag: WindowDrag, options: PdfBoxDragOptions) {
    this.windowDrag = windowDrag;
    this.options = options;
  }

  get isActive(): boolean {
    return this.current !== null;
  }

  /** Where the box is shown while the user drags it. */
  rectOf(id: string): PdfNormalizedRect | null {
    return this.current?.id === id ? this.current.rect : null;
  }

  start(
    event: MouseEvent,
    pageEl: HTMLElement,
    box: { id: string; rect: PdfNormalizedRect },
    mode: PdfBoxDragMode,
  ): void {
    const { clientX: startX, clientY: startY } = event;
    const origin = { ...box.rect };
    this.current = { id: box.id, rect: { ...origin } };
    this.windowDrag.start(
      (moveEvent) => {
        if (!this.current) return;
        const page = pageEl.getBoundingClientRect();
        if (page.width <= 0 || page.height <= 0) return;
        const dx = (moveEvent.clientX - startX) / page.width;
        const dy = (moveEvent.clientY - startY) / page.height;
        const rect =
          mode === "move"
            ? this.options.clampMove({ ...origin, left: origin.left + dx, top: origin.top + dy })
            : this.options.clampResize(origin, origin.width + dx, origin.height + dy);
        this.current = { ...this.current, rect };
      },
      () => {
        const dropped = this.current;
        this.current = null;
        if (dropped) this.options.onDrop(dropped.id, dropped.rect);
      },
    );
  }

  /** Goes on with a box whose id changed, or stops when it is gone. */
  follow(newId: (id: string) => string | null): void {
    if (!this.current) return;
    const id = newId(this.current.id);
    this.current = id === null ? null : { ...this.current, id };
  }

  /** Leaves the box where it was. */
  cancel(): void {
    this.current = null;
  }
}
