import { describe, expect, it } from "vitest";
import {
  clampNormalizedRect,
  clampNormalizedResizeRect,
  nextUniqueId,
  normalizedPointIn,
  rotateNormalizedPoint,
  rotateNormalizedRect,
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

describe("turning positions along with their page", () => {
  const rect = { left: 0.1, top: 0.2, width: 0.3, height: 0.05 };
  const close = (actual: object, expected: Record<string, number>) => {
    for (const [key, value] of Object.entries(expected)) {
      expect((actual as Record<string, number>)[key]).toBeCloseTo(value, 6);
    }
  };

  it("turns a rectangle clockwise", () => {
    // A strip near the upper left ends up near the upper right, standing on its end.
    close(rotateNormalizedRect(rect, 90), { left: 0.75, top: 0.1, width: 0.05, height: 0.3 });
    close(rotateNormalizedRect(rect, 180), { left: 0.6, top: 0.75, width: 0.3, height: 0.05 });
    close(rotateNormalizedRect(rect, 270), { left: 0.2, top: 0.6, width: 0.05, height: 0.3 });
    close(rotateNormalizedRect(rect, -90), { left: 0.2, top: 0.6, width: 0.05, height: 0.3 });
  });

  it("turns a point clockwise", () => {
    close(rotateNormalizedPoint({ x: 0.1, y: 0.2 }, 90), { x: 0.8, y: 0.1 });
    close(rotateNormalizedPoint({ x: 0.1, y: 0.2 }, 360), { x: 0.1, y: 0.2 });
  });

  it("finds a point of the window on a page, at most on its edge", () => {
    const page = { left: 100, top: 50, width: 200, height: 400 };
    expect(normalizedPointIn(page, 150, 250)).toEqual({ x: 0.25, y: 0.5 });
    expect(normalizedPointIn(page, 0, 900)).toEqual({ x: 0, y: 1 });
    expect(normalizedPointIn({ ...page, width: 0 }, 150, 250)).toEqual({ x: 0.5, y: 0.5 });
  });
});
