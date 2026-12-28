<script lang="ts">
  import { modalBackdrop, modalPop } from "../lib/motion";
  import type { TemplateForm, Templates } from "../lib/templates.svelte";
  import TemplateFields from "./TemplateFields.svelte";

  interface Props {
    templates: Templates;
    form: TemplateForm;
  }

  let { templates, form }: Props = $props();

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void templates.save();
    }
  }
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
>
  <div
    transition:modalPop
    role="dialog"
    aria-modal="true"
    aria-label="Save as Template"
    tabindex="-1"
    data-testid="save-template-modal"
    onkeydown={handleKeydown}
    class="flex h-[75vh] max-h-[600px] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <div class="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
      <h2 class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
        Save as Template
      </h2>
      <button
        type="button"
        aria-label="Close Save as Template"
        onclick={templates.cancel}
        class="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        &#x2715;
      </button>
    </div>

    {#if templates.error}
      <div
        role="alert"
        class="border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300"
      >
        {templates.error}
      </div>
    {/if}

    <TemplateFields {templates} {form} />

    <div class="flex items-center justify-end gap-2 border-t border-zinc-200 px-5 py-3 text-xs dark:border-zinc-800">
      <button
        type="button"
        disabled={templates.isBusy}
        onclick={templates.cancel}
        class="rounded-md px-3 py-1.5 text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        Cancel
      </button>
      <button
        type="button"
        disabled={!templates.canSave}
        onclick={() => void templates.save()}
        class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        {templates.isBusy ? "Saving…" : "Save Template"}
      </button>
    </div>
  </div>
</div>
