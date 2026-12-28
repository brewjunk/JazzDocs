<script lang="ts">
  import { onMount } from "svelte";
  import type { TemplateForm, Templates } from "../lib/templates.svelte";

  interface Props {
    templates: Templates;
    form: TemplateForm;
  }

  let { templates, form }: Props = $props();

  const NEW_CATEGORY = "\n";
  let namesCategory = $state(false);
  let nameInput: HTMLInputElement | null = $state(null);

  const canEditBody = $derived(form.mode !== "save");
  const draft = $derived(form.draft);

  onMount(() => {
    nameInput?.focus();
    nameInput?.select();
  });

  function handleCategoryChange(event: Event) {
    const { value } = event.currentTarget as HTMLSelectElement;
    namesCategory = value === NEW_CATEGORY;
    draft.category = namesCategory ? "" : value;
  }

  function focusOnMount(input: HTMLInputElement) {
    input.focus();
  }

  const fieldClass =
    "w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500";
  const labelClass = "mb-1 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400";
  const quietButtonClass =
    "rounded-md border border-amber-400 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950";
  const strongButtonClass =
    "rounded-md bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100";
</script>

<div class="flex min-h-0 flex-1 flex-col" data-testid="template-form">
  {#if templates.isAskingToDiscard}
    <div
      role="alert"
      class="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200"
    >
      <span>Discard your changes to this template?</span>
      <div class="flex shrink-0 items-center gap-2">
        <button type="button" onclick={templates.discard} class={quietButtonClass}>
          Discard Changes
        </button>
        <button type="button" onclick={templates.cancel} class={strongButtonClass}>
          Keep Editing
        </button>
      </div>
    </div>
  {:else if templates.nameTaken !== null}
    <div
      role="alert"
      class="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200"
    >
      <span class="min-w-0">
        You already have a template named <strong class="font-semibold">{templates.nameTaken}</strong>.
      </span>
      <div class="flex shrink-0 items-center gap-2">
        <button type="button" onclick={() => void templates.replace()} class={quietButtonClass}>
          Replace
        </button>
        <button
          type="button"
          onclick={() => {
            templates.cancel();
            nameInput?.focus();
            nameInput?.select();
          }}
          class={strongButtonClass}
        >
          Change Name
        </button>
      </div>
    </div>
  {/if}

  <div class="grid shrink-0 grid-cols-2 gap-x-3 gap-y-2.5 px-5 pt-4">
    <div>
      <label for="template-name-input" class={labelClass}>Template name</label>
      <input
        id="template-name-input"
        bind:this={nameInput}
        bind:value={draft.name}
        type="text"
        maxlength="100"
        disabled={templates.isBusy}
        class={fieldClass}
      />
    </div>
    <div>
      <label for="template-category-select" class={labelClass}>Category</label>
      <select
        id="template-category-select"
        value={namesCategory ? NEW_CATEGORY : draft.category}
        onchange={handleCategoryChange}
        disabled={templates.isBusy}
        class={fieldClass}
      >
        {#each templates.categories as category (category)}
          <option value={category}>{category}</option>
        {/each}
        <option value={NEW_CATEGORY}>New category…</option>
      </select>
      {#if namesCategory}
        <input
          {@attach focusOnMount}
          bind:value={draft.category}
          type="text"
          maxlength="60"
          aria-label="New category name"
          placeholder="Category name"
          disabled={templates.isBusy}
          class={`${fieldClass} mt-1.5`}
        />
      {/if}
    </div>
    <div class="col-span-2">
      <label for="template-description-input" class={labelClass}>Description (optional)</label>
      <input
        id="template-description-input"
        bind:value={draft.description}
        type="text"
        maxlength="200"
        disabled={templates.isBusy}
        class={fieldClass}
      />
    </div>
  </div>

  <div class="flex min-h-0 flex-1 flex-col px-5 pb-4 pt-3">
    <div class="mb-1 flex items-baseline justify-between gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
      <span class="font-medium">{canEditBody ? "Markdown" : "Template preview"}</span>
      <span>
        <code class="font-mono">{"{{title}}"}</code> and <code class="font-mono">{"{{date}}"}</code> are filled in when the template is used.
      </span>
    </div>
    {#if canEditBody}
      <textarea
        bind:value={draft.body}
        aria-label="Template Markdown"
        spellcheck="false"
        disabled={templates.isBusy}
        class="min-h-0 flex-1 resize-none rounded-lg border border-zinc-300 bg-white p-4 font-mono text-[12px] leading-relaxed text-zinc-800 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
      ></textarea>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (so that the keyboard can scroll it) -->
      <pre
        tabindex="0"
        aria-label="Template preview"
        data-testid="save-template-preview"
        class="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-200 bg-zinc-50 p-4 font-mono text-[12px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">{draft.body}</pre>
    {/if}
  </div>
</div>
