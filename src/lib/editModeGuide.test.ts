import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditModeGuide } from "./editModeGuide.svelte";

describe("EditModeGuide", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("opens with Edit Mode each time until the user turns that off", () => {
    const guide = new EditModeGuide();
    guide.showWithEditMode();
    expect(guide.isOpen).toBe(true);
    guide.close();
    guide.showWithEditMode();
    expect(guide.isOpen).toBe(true);

    guide.setHidden(true);
    expect(guide.isOpen).toBe(true);
    guide.close();
    guide.showWithEditMode();
    expect(guide.isOpen).toBe(false);
  });

  it("still opens from the menu, where the choice can be taken back", () => {
    new EditModeGuide().setHidden(true);
    const guide = new EditModeGuide();
    guide.show();
    expect(guide.isOpen).toBe(true);
    expect(guide.isHidden).toBe(true);
    guide.setHidden(false);
    guide.close();
    guide.showWithEditMode();
    expect(guide.isOpen).toBe(true);
  });

  it("follows the choice made in another window", () => {
    const guide = new EditModeGuide();
    new EditModeGuide().setHidden(true);
    guide.showWithEditMode();
    expect(guide.isOpen).toBe(false);
  });

  it("keeps the choice for the window when it cannot be stored", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    const guide = new EditModeGuide();
    guide.setHidden(true);
    guide.showWithEditMode();
    expect(guide.isOpen).toBe(false);
  });
});
