import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAppHost } from "../test/fakeAppHost";
import { DefaultAppPrompt } from "./defaultAppPrompt.svelte";

describe("DefaultAppPrompt", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  function startPrompt(app = createFakeAppHost()) {
    const prompt = new DefaultAppPrompt(app.host);
    prompt.offer();
    return { ...app, prompt };
  }

  it("comes back with the next start after it was dismissed", () => {
    const { prompt } = startPrompt();
    expect(prompt.isShown).toBe(true);
    prompt.dismiss();
    expect(prompt.isShown).toBe(false);
    expect(startPrompt().prompt.isShown).toBe(true);
  });

  it("stays away once the user turns it off", () => {
    const { prompt } = startPrompt();
    prompt.dontShowAgain();
    expect(prompt.isShown).toBe(false);
    expect(startPrompt().prompt.isShown).toBe(false);
  });

  it("stays away once the user has opened the setting", async () => {
    const { prompt, fake } = startPrompt();
    await prompt.openSettings();
    expect(fake.defaultAppsSettingsCalls).toBe(1);
    expect(prompt.isShown).toBe(false);
    expect(startPrompt().prompt.isShown).toBe(false);
  });

  it("stays and shows the error when the setting cannot be opened", async () => {
    const { prompt, shell } = startPrompt(
      createFakeAppHost({}, { openDefaultAppsSettings: () => Promise.reject(new Error("blocked")) }),
    );
    await prompt.openSettings();
    expect(shell.error).toBe("blocked");
    expect(prompt.isShown).toBe(true);
  });

  it("only asks in the primary window", () => {
    expect(startPrompt(createFakeAppHost({ isSecondaryWindow: true })).prompt.isShown).toBe(false);
  });

  it("does not ask when the choice cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(startPrompt().prompt.isShown).toBe(false);
  });
});
