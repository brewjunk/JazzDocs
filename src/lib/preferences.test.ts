import { describe, expect, it } from "vitest";
import { createFakeAppHost } from "../test/fakeAppHost";
import { Preferences } from "./preferences.svelte";

describe("Preferences", () => {
  it("shows the Theme that is stored", async () => {
    const { host, fake } = createFakeAppHost();
    const preferences = new Preferences(host);
    await preferences.toggleTheme();
    expect(fake.themeChanges).toEqual(["dark"]);
    expect(document.documentElement).toHaveClass("dark");
    await preferences.toggleTheme();
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("changes nothing when a choice cannot be stored", async () => {
    const { host, fake, shell } = createFakeAppHost();
    fake.ipc.setAutoSave = () => Promise.reject(new Error("disk full"));
    const preferences = new Preferences(host);
    await preferences.toggleAutoSave();
    expect(preferences.autoSave).toBe(false);
    expect(shell.error).toBe("disk full");
  });
});
