import { fromPartial } from "@total-typescript/shoehorn";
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
    return fromPartial(anim);
  };
}

if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      fromPartial({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      });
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
