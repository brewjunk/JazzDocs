import { describe, expect, it } from "vitest";
import {
  drawerSlide,
  floatingPop,
  menuPop,
  modalBackdrop,
  modalPop,
  MOTION_DURATION,
  prefersReducedMotion,
  sheetDrop,
  stripSlide,
} from "./motion";

describe("motion helpers", () => {
  it("defines micro-spring durations within the 140ms-180ms range", () => {
    for (const duration of Object.values(MOTION_DURATION)) {
      expect(duration).toBeGreaterThanOrEqual(140);
      expect(duration).toBeLessThanOrEqual(180);
    }
  });

  it("returns instant 0ms transitions in jsdom / reduced-motion environments", () => {
    expect(prefersReducedMotion()).toBe(true);
    const el = document.createElement("div");
    expect(modalBackdrop(el).duration).toBe(0);
    expect(modalPop(el).duration).toBe(0);
    expect(sheetDrop(el).duration).toBe(0);
    expect(menuPop(el).duration).toBe(0);
    expect(floatingPop(el).duration).toBe(0);
    expect(stripSlide(el).duration).toBe(0);
    expect(drawerSlide(el, { side: "left" }).duration).toBe(0);
    expect(drawerSlide(el, { side: "right" }).duration).toBe(0);
  });
});
