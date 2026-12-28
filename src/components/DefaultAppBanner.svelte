<script lang="ts">
  import { isLinux } from "../lib/platform";

  interface Props {
    /** The user has just made JazzDocs the default app from here. */
    isDefault: boolean;
    onSetDefault: () => void;
    onDismiss: () => void;
    onDontShowAgain: () => void;
  }

  let { isDefault, onSetDefault, onDismiss, onDontShowAgain }: Props = $props();
</script>

<div
  data-testid="default-app-banner"
  role="region"
  aria-label="Default app prompt"
  class="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-1.5 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
>
  <span>
    JazzDocs {isDefault ? "is now" : "can be"} your default app for .pdf and .md Documents.
  </span>
  <div class="flex shrink-0 items-center gap-2">
    {#if !isDefault}
      <button
        type="button"
        title={isLinux() ? undefined : "Opens Default apps in Windows Settings"}
        onclick={onSetDefault}
        class="rounded bg-zinc-900 px-2.5 py-1 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Set as Default App
      </button>
    {/if}
    <button
      type="button"
      onclick={onDismiss}
      class="rounded border border-zinc-300 bg-white px-2.5 py-1 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      {isDefault ? "Dismiss" : "Not Now"}
    </button>
    {#if !isDefault}
      <button
        type="button"
        onclick={onDontShowAgain}
        class="rounded px-2 py-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
      >
        Don't show again
      </button>
    {/if}
  </div>
</div>
