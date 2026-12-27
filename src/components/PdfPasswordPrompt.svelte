<script lang="ts">
  import { tick } from "svelte";
  import type { PdfDocumentSession } from "../lib/pdfSession.svelte";

  /** Asks for the password of a locked PDF Document. */
  interface Props {
    session: PdfDocumentSession;
    onUnlock: (password: string) => Promise<void>;
    onCancel: () => void;
  }

  let { session, onUnlock, onCancel }: Props = $props();

  let input = $state<HTMLInputElement | null>(null);
  let password = $state("");
  let unlocking = $state(false);
  let lastPath: string | null = null;

  async function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (unlocking) return;
    unlocking = true;
    try {
      await onUnlock(password);
    } finally {
      unlocking = false;
    }
  }

  // Focus the password for another Document, and again after each wrong password
  $effect(() => {
    if (session.path !== lastPath) {
      lastPath = session.path;
      password = "";
    }
    const isRetry = session.incorrectPassword;
    void session.passwordAttemptSeq;
    void tick().then(() => {
      input?.focus();
      if (isRetry) input?.select();
    });
  });
</script>

<div
  data-testid="pdf-password-prompt"
  class="flex flex-1 items-center justify-center p-6"
>
  <form
    onsubmit={handleSubmit}
    class="w-full max-w-sm rounded-lg border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950"
  >
    <h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
      Password Required
    </h2>
    <p class="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
      {session.title} is password protected.
    </p>

    <label class="mt-4 block">
      <span class="sr-only">PDF password</span>
      <input
        bind:this={input}
        bind:value={password}
        type="password"
        aria-label="PDF password"
        placeholder="Enter password…"
        autocomplete="off"
        class="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
      />
    </label>

    {#if session.incorrectPassword}
      <p
        role="alert"
        class="mt-2 text-xs font-medium text-red-600 dark:text-red-400"
      >
        Incorrect password. Please try again.
      </p>
    {/if}

    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        onclick={onCancel}
        class="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        Cancel
      </button>
      <button
        type="submit"
        disabled={unlocking || password.length === 0}
        class="rounded-md bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Unlock
      </button>
    </div>
  </form>
</div>
