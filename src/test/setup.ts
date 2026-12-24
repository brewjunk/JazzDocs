import "@testing-library/jest-dom/vitest";

if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

if (typeof Element !== "undefined" && !Element.prototype.animate) {
  Element.prototype.animate = () => {
    const anim: {
      cancel: () => void;
      finish: () => void;
      pause: () => void;
      play: () => void;
      reverse: () => void;
      onfinish: ((ev?: Event) => void) | null;
      oncancel: ((ev?: Event) => void) | null;
      finished: Promise<unknown>;
    } = {
      cancel() {},
      finish() {
        this.onfinish?.();
      },
      pause() {},
      play() {},
      reverse() {},
      onfinish: null,
      oncancel: null,
      finished: Promise.resolve(),
    };
    queueMicrotask(() => {
      anim.onfinish?.();
    });
    return anim as unknown as Animation;
  };
}

if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
}

if (typeof document !== "undefined" && !document.elementFromPoint) {
  document.elementFromPoint = () => null;
}

if (typeof window !== "undefined" && !window.ResizeObserver) {
  window.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
