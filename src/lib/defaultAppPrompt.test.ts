import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAppHost } from "../test/fakeAppHost";
import { DefaultAppPrompt } from "./defaultAppPrompt.svelte";

describe("DefaultAppPrompt", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  async function startPrompt(app = createFakeAppHost()) {
    const prompt = new DefaultAppPrompt(app.host);
    await prompt.offer();
    return { ...app, prompt };
  }

  it("comes back with the next start after it was dismissed", async () => {
    const { prompt } = await startPrompt();
    expect(prompt.isShown).toBe(true);
    prompt.dismiss();
    expect(prompt.isShown).toBe(false);
    expect((await startPrompt()).prompt.isShown).toBe(true);
  });

  it("stays away once the user turns it off", async () => {
    const { prompt } = await startPrompt();
    prompt.dontShowAgain();
    expect(prompt.isShown).toBe(false);
    expect((await startPrompt()).prompt.isShown).toBe(false);
  });

  it("stays away once the user has opened the setting", async () => {
    const { prompt, fake } = await startPrompt();
    await prompt.openSettings();
    expect(fake.defaultAppsSettingsCalls).toBe(1);
    expect(prompt.isShown).toBe(false);
    expect((await startPrompt()).prompt.isShown).toBe(false);
  });

  it("says on Linux that JazzDocs has become the default app, until it is dismissed", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    const { prompt } = await startPrompt();
    expect(prompt.isDefault).toBe(false);
    await prompt.openSettings();
    expect([prompt.isShown, prompt.isDefault]).toEqual([true, true]);
    prompt.dismiss();
    expect(prompt.isShown).toBe(false);
    expect((await startPrompt()).prompt.isShown).toBe(false);
  });

  it("stays and shows the error when the setting cannot be opened", async () => {
    const { prompt, shell } = await startPrompt(
      createFakeAppHost({}, { openDefaultAppsSettings: () => Promise.reject(new Error("blocked")) }),
    );
    await prompt.openSettings();
    expect(shell.error).toBe("blocked");
    expect(prompt.isShown).toBe(true);
  });

  it("only asks in the primary window", async () => {
    const { prompt } = await startPrompt(createFakeAppHost({ isSecondaryWindow: true }));
    expect(prompt.isShown).toBe(false);
  });

  it("does not ask when the choice cannot be read", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect((await startPrompt()).prompt.isShown).toBe(false);
  });

  it("stays away when JazzDocs is the default app already", async () => {
    const { prompt } = await startPrompt(createFakeAppHost({ isDefaultApp: true }));
    expect(prompt.isShown).toBe(false);
  });

  it("asks when Windows cannot tell which app is the default", async () => {
    const { prompt, shell } = await startPrompt(
      createFakeAppHost({}, { isDefaultApp: () => Promise.reject(new Error("blocked")) }),
    );
    expect(prompt.isShown).toBe(true);
    expect(shell.error).toBeNull();
  });

  it("stays away when the user opens the setting before Windows has answered", async () => {
    let answer!: (isDefault: boolean) => void;
    const { host } = createFakeAppHost(
      {},
      { isDefaultApp: () => new Promise<boolean>((resolve) => (answer = resolve)) },
    );
    const prompt = new DefaultAppPrompt(host);
    const offered = prompt.offer();
    await prompt.openSettings();
    answer(false);
    await offered;
    expect(prompt.isShown).toBe(false);
  });
});
