import { describe, expect, it } from "vitest";
import {
  clampNormalizedRect,
  clampNormalizedResizeRect,
  nextUniqueId,
} from "./pdfGeometry";

describe("pdfGeometry", () => {
  it("generates unique prefixed IDs that do not collide with existing IDs", () => {
    const existing = ["ann-1", "ann-2"];
    const id1 = nextUniqueId("ann", existing);
    const id2 = nextUniqueId("ann", [...existing, id1]);
    expect(id1.startsWith("ann-")).toBe(true);
    expect(id2.startsWith("ann-")).toBe(true);
    expect(id1).not.toBe(id2);
    expect(existing).not.toContain(id1);
  });

  it("clamps normalized rectangles within page bounds and minimum dimensions", () => {
    const tooSmall = clampNormalizedRect(
      { left: -0.2, top: -0.1, width: 0.01, height: 0.01 },
      0.08,
      0.05,
    );
    expect(tooSmall).toEqual({ left: 0.01, top: 0.01, width: 0.08, height: 0.05 });

    const overflowing = clampNormalizedRect(
      { left: 0.9, top: 0.92, width: 0.3, height: 0.25 },
      0.08,
      0.05,
    );
    expect(overflowing.left).toBeCloseTo(0.69, 5);
    expect(overflowing.top).toBeCloseTo(0.74, 5);
    expect(overflowing.width).toBe(0.3);
    expect(overflowing.height).toBe(0.25);
  });

  it("clamps resize rectangles relative to origin without exceeding page edges", () => {
    const resized = clampNormalizedResizeRect(
      { left: 0.7, top: 0.8, width: 0.1, height: 0.1 },
      0.5,
      0.5,
      0.08,
      0.05,
    );
    expect(resized.left).toBe(0.7);
    expect(resized.top).toBe(0.8);
    expect(resized.width).toBeCloseTo(0.29, 5);
    expect(resized.height).toBeCloseTo(0.19, 5);

    const shrunk = clampNormalizedResizeRect(
      { left: 0.2, top: 0.2, width: 0.2, height: 0.2 },
      0.01,
      0.01,
      0.08,
      0.05,
    );
    expect(shrunk).toEqual({ left: 0.2, top: 0.2, width: 0.08, height: 0.05 });
  });
});
