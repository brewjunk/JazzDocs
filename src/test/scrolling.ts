import { afterEach } from "vitest";

const undo: Array<() => void> = [];

afterEach(() => {
  for (const restore of undo.splice(0)) restore();
});

/** The height of what a page area holds, from the styles that the PDF viewer gives it. */
function contentHeight(area: HTMLElement): number {
  const stage = area.firstElementChild as HTMLElement | null;
  return (parseFloat(stage?.style.height ?? "") || 0) + (parseFloat(area.style.paddingTop) || 0);
}

/**
 * Gives the page areas of the PDF viewer a height until the test ends, and stops them at the end
 * of their content as a browser does, which jsdom does not. Returns a function that changes the
 * height, as when the window changes size.
 */
export function limitScrolling(initialHeight: number): (height: number) => void {
  let height = initialHeight;
  const positions = new Map<HTMLElement, number>();
  const observers = new Set<() => void>();
  const isPageArea = (el: Element): el is HTMLElement =>
    el instanceof HTMLElement && el.dataset.testid === "pdf-scroll-container";

  /** The position after layout. A change is told a little later, as in a browser. */
  function moveTo(area: HTMLElement, top: number): number {
    const next = Math.max(0, Math.min(top, contentHeight(area) - height));
    if (next !== (positions.get(area) ?? 0)) {
      setTimeout(() => area.dispatchEvent(new Event("scroll")));
    }
    positions.set(area, next);
    return next;
  }

  function override(name: "scrollTop" | "clientHeight", own: PropertyDescriptor): void {
    const original = Object.getOwnPropertyDescriptor(Element.prototype, name)!;
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      get(this: Element) {
        return isPageArea(this) ? own.get!.call(this) : original.get!.call(this);
      },
      set(this: Element, value: number) {
        if (isPageArea(this)) own.set?.call(this, value);
        else original.set?.call(this, value);
      },
    });
    undo.push(() => Object.defineProperty(Element.prototype, name, original));
  }
  override("clientHeight", { get: () => height });
  override("scrollTop", {
    get(this: HTMLElement) {
      return moveTo(this, positions.get(this) ?? 0);
    },
    set(this: HTMLElement, top: number) {
      moveTo(this, top);
    },
  });

  const OriginalObserver = window.ResizeObserver;
  window.ResizeObserver = class implements ResizeObserver {
    private readonly notify: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.notify = () => callback([], this);
    }
    observe(): void {
      observers.add(this.notify);
    }
    unobserve(): void {
      observers.delete(this.notify);
    }
    disconnect(): void {
      observers.delete(this.notify);
    }
  };
  undo.push(() => (window.ResizeObserver = OriginalObserver));

  return (next) => {
    height = next;
    for (const area of positions.keys()) moveTo(area, positions.get(area) ?? 0);
    for (const notify of [...observers]) notify();
  };
}
