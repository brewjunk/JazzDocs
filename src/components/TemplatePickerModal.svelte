<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { MarkdownTemplateInfo } from "../lib/ipc";
  import { modalBackdrop, modalPop } from "../lib/motion";
  import { trashName } from "../lib/platform";
  import {
    fileNameFromPath,
    groupTemplatesByCategory,
    localDateIso,
    renderTemplatePreview,
    titleFromFilename,
  } from "../lib/markdownTemplates";
  import type { Templates } from "../lib/templates.svelte";
  import TemplateFields from "./TemplateFields.svelte";

  interface Props {
    templates: Templates;
  }

  let { templates }: Props = $props();

  let searchQuery = $state("");
  let customTitle = $state("");
  let todayIso = $state(localDateIso());
  let searchInputRef: HTMLInputElement | null = $state(null);
  let listContainerRef: HTMLDivElement | null = $state(null);

  const groups = $derived(groupTemplatesByCategory(templates.list, searchQuery));
  const flatTemplates = $derived(groups.flatMap((g) => g.templates));

  const selectedTemplate = $derived.by(() => {
    if (flatTemplates.length === 0) return null;
    const found = flatTemplates.find((t) => t.id === templates.selectedId);
    return found ?? flatTemplates[0];
  });

  const effectiveTitle = $derived.by(() => {
    if (!selectedTemplate) return "Untitled";
    const trimmed = customTitle.trim();
    return trimmed.length > 0
      ? trimmed
      : titleFromFilename(selectedTemplate.defaultFilename);
  });

  const renderedPreview = $derived.by(() => {
    if (!selectedTemplate) return "";
    return renderTemplatePreview(
      selectedTemplate.body,
      effectiveTitle,
      todayIso,
    );
  });

  $effect(() => {
    if (flatTemplates.length === 0) {
      templates.selectedId = null;
      return;
    }
    if (!templates.selectedId || !flatTemplates.some((t) => t.id === templates.selectedId)) {
      templates.selectedId = flatTemplates[0].id;
    }
  });

  onMount(() => {
    todayIso = localDateIso();
    void tick().then(() => {
      searchInputRef?.focus();
    });
  });

  // The fields of the form had the focus, and the arrow keys need it here again.
  let hadForm = false;
  $effect(() => {
    const hasForm = templates.form !== null;
    if (hadForm && !hasForm) void tick().then(() => searchInputRef?.focus());
    hadForm = hasForm;
  });

  function selectTemplate(template: MarkdownTemplateInfo) {
    templates.selectedId = template.id;
    templates.clearCollision();
  }

  function moveSelection(delta: number) {
    if (flatTemplates.length === 0) return;
    const currentIndex = selectedTemplate
      ? flatTemplates.findIndex((t) => t.id === selectedTemplate.id)
      : 0;
    const nextIndex =
      (currentIndex + delta + flatTemplates.length) % flatTemplates.length;
    const next = flatTemplates[nextIndex];
    templates.selectedId = next.id;
    templates.clearCollision();
    void tick().then(() => {
      const btn = listContainerRef?.querySelector<HTMLButtonElement>(
        `[data-template-id="${CSS.escape(next.id)}"]`,
      );
      btn?.scrollIntoView({ block: "nearest" });
    });
  }

  function editSelected() {
    if (!selectedTemplate) return;
    // A new name may not match the search, which would hide the template after saving.
    const template = selectedTemplate;
    templates.selectedId = template.id;
    searchQuery = "";
    templates.edit(template);
  }

  function triggerCreate() {
    if (!selectedTemplate || templates.isBusy || templates.form) return;
    void templates.create(selectedTemplate, customTitle.trim(), todayIso);
  }

  function handleModalKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      templates.cancel();
      return;
    }
    if (templates.form) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      moveSelection(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      moveSelection(-1);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      const target = event.target;
      // Allow Enter on non-submit action buttons (e.g. Cancel, Open Templates Folder, collision buttons)
      if (target instanceof HTMLButtonElement && !target.dataset.templateOption) {
        return;
      }
      if (templates.collision || templates.toDelete) return;
      event.preventDefault();
      event.stopPropagation();
      triggerCreate();
    }
  }
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget) templates.closePicker();
  }}
>
  <div
    transition:modalPop
    role="dialog"
    aria-modal="true"
    aria-label="New Markdown from Template"
    tabindex="-1"
    data-testid="template-picker-modal"
    onkeydown={handleModalKeydown}
    class="flex h-[80vh] max-h-[680px] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <!-- Header -->
    <div class="flex items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
      <div class="min-w-0">
        <h2 class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          New from Template
        </h2>
        <p class="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
          Choose a built-in Markdown template or one of your own.
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onclick={() => void templates.openCustomFolder()}
          title={templates.customDir ? `Open ${templates.customDir}` : "Open custom templates folder"}
          data-testid="open-templates-folder-btn"
          class="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Custom Folder
        </button>
        <button
          type="button"
          onclick={() => void templates.refresh()}
          disabled={templates.isLoading || templates.form !== null}
          title="Reload templates from disk"
          data-testid="refresh-templates-btn"
          class="rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Refresh
        </button>
        <button
          type="button"
          aria-label="Close Template Picker"
          onclick={templates.closePicker}
          class="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          &#x2715;
        </button>
      </div>
    </div>

    {#if templates.error}
      <div
        role="alert"
        class="border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300"
      >
        {templates.error}
      </div>
    {/if}

    {#if templates.collision}
      <div
        role="alert"
        data-testid="template-collision-banner"
        class="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200"
      >
        <span class="min-w-0">
          <strong class="font-semibold">{fileNameFromPath(templates.collision.path)}</strong> already exists and was not overwritten.
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={templates.isBusy}
            data-testid="template-collision-save-copy"
            onclick={() => void templates.createCopy()}
            class="rounded-md bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 disabled:opacity-50 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
          >
            Save as {fileNameFromPath(templates.collision.suggestedPath)}
          </button>
          <button
            type="button"
            disabled={templates.isBusy}
            data-testid="template-collision-overwrite"
            onclick={() => void templates.overwrite()}
            class="rounded-md border border-amber-400 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
          >
            Overwrite Existing
          </button>
          <button
            type="button"
            onclick={templates.clearCollision}
            class="rounded-md px-2 py-1 text-amber-800 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/50"
          >
            Cancel
          </button>
        </div>
      </div>
    {/if}

    {#if templates.toDelete}
      <div
        role="alert"
        class="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200"
      >
        <span class="min-w-0">
          Move <strong class="font-semibold">{templates.toDelete.name}</strong> to the {trashName()}?
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={templates.isBusy}
            onclick={() => void templates.deleteAsConfirmed()}
            class="rounded-md border border-amber-400 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
          >
            Move to {trashName()}
          </button>
          <button
            type="button"
            disabled={templates.isBusy}
            onclick={templates.cancel}
            class="rounded-md bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 disabled:opacity-50 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
          >
            Keep Template
          </button>
        </div>
      </div>
    {/if}

    <!-- Body: 2-pane picker + preview -->
    <div class="flex min-h-0 flex-1 overflow-hidden">
      <!-- Left Pane: Search + Category List -->
      <div
        inert={templates.form !== null}
        class={`flex w-[38%] min-w-[260px] flex-col border-r border-zinc-200 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-950/40 ${templates.form ? "opacity-50" : ""}`}
      >
        <div class="border-b border-zinc-200/80 p-3 dark:border-zinc-800/80">
          <div class="relative">
            <input
              bind:this={searchInputRef}
              bind:value={searchQuery}
              type="text"
              placeholder="Search templates…"
              aria-label="Search templates"
              data-testid="template-search-input"
              class="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 pr-7 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            {#if searchQuery}
              <button
                type="button"
                aria-label="Clear search"
                onclick={() => {
                  searchQuery = "";
                  searchInputRef?.focus();
                }}
                class="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              >
                &#x2715;
              </button>
            {/if}
          </div>
        </div>

        <div
          bind:this={listContainerRef}
          role="listbox"
          aria-label="Markdown Templates"
          class="min-h-0 flex-1 overflow-y-auto px-2 py-2"
        >
          {#if templates.isLoading && templates.list.length === 0}
            <p class="px-3 py-6 text-center text-xs text-zinc-400">
              Loading templates…
            </p>
          {:else if groups.length === 0}
            <p class="px-3 py-6 text-center text-xs text-zinc-400">
              No matching templates.
            </p>
          {:else}
            {#each groups as group (group.category)}
              <div class="mb-3 last:mb-1">
                <div class="px-2.5 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                  {group.category}
                </div>
                <div class="space-y-0.5">
                  {#each group.templates as tpl (tpl.id)}
                    <button
                      type="button"
                      role="option"
                      aria-selected={selectedTemplate?.id === tpl.id}
                      data-template-option="true"
                      data-template-id={tpl.id}
                      onclick={() => selectTemplate(tpl)}
                      ondblclick={triggerCreate}
                      class={`w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
                        selectedTemplate?.id === tpl.id
                          ? "bg-blue-600 text-white shadow-2xs dark:bg-blue-500"
                          : "text-zinc-800 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800/80"
                      }`}
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="truncate text-xs font-semibold">
                          {tpl.name}
                        </span>
                        {#if tpl.source === "custom"}
                          <span
                            class={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide ${
                              selectedTemplate?.id === tpl.id
                                ? "bg-white/20 text-white"
                                : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
                            }`}
                          >
                            Custom
                          </span>
                        {/if}
                      </div>
                      {#if tpl.description}
                        <p
                          class={`mt-0.5 line-clamp-2 text-[11px] leading-snug ${
                            selectedTemplate?.id === tpl.id
                              ? "text-blue-100"
                              : "text-zinc-500 dark:text-zinc-400"
                          }`}
                        >
                          {tpl.description}
                        </p>
                      {/if}
                    </button>
                  {/each}
                </div>
              </div>
            {/each}
          {/if}
        </div>
      </div>

      <!-- Right Pane: Details + Live Preview -->
      <div class="flex min-w-0 flex-1 flex-col bg-white dark:bg-zinc-900">
        {#if templates.form}
          <TemplateFields {templates} form={templates.form} />
        {:else if selectedTemplate}
          <div class="border-b border-zinc-200/80 px-5 py-3 dark:border-zinc-800/80">
            <div class="flex items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <h3 class="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {selectedTemplate.name}
                </h3>
                <span class="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {selectedTemplate.defaultFilename}
                </span>
              </div>
              <div class="flex shrink-0 items-center gap-1.5">
                <span class="mr-1 font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                  {todayIso}
                </span>
                <button
                  type="button"
                  disabled={templates.isBusy}
                  onclick={editSelected}
                  class="rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {selectedTemplate.source === "custom" ? "Edit" : "Edit a Copy"}
                </button>
                {#if selectedTemplate.source === "custom"}
                  <button
                    type="button"
                    disabled={templates.isBusy}
                    onclick={() => selectedTemplate && templates.askToDelete(selectedTemplate)}
                    class="rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-red-700 transition-colors hover:bg-red-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-red-300 dark:hover:bg-red-950/60"
                  >
                    Delete
                  </button>
                {/if}
              </div>
            </div>

            <div class="mt-2.5 flex items-center gap-2">
              <label
                for="template-title-input"
                class="shrink-0 text-[11px] font-medium text-zinc-500 dark:text-zinc-400"
              >
                Title
              </label>
              <input
                id="template-title-input"
                bind:value={customTitle}
                type="text"
                placeholder={titleFromFilename(selectedTemplate.defaultFilename)}
                data-testid="template-title-input"
                class="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </div>
          </div>

          <div class="min-h-0 flex-1 overflow-y-auto bg-zinc-50/50 px-5 py-4 dark:bg-zinc-950/50">
            <div class="mb-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              Preview
            </div>
            <pre
              data-testid="template-preview"
              class="whitespace-pre-wrap break-words rounded-lg border border-zinc-200/80 bg-white p-4 font-mono text-[12px] leading-relaxed text-zinc-800 shadow-2xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
            >{renderedPreview}</pre>
          </div>
        {:else}
          <div class="flex flex-1 items-center justify-center p-6 text-xs text-zinc-400">
            Select a template to preview.
          </div>
        {/if}
      </div>
    </div>

    <!-- Footer -->
    <div class="flex items-center justify-between gap-3 border-t border-zinc-200 px-5 py-3 text-xs dark:border-zinc-800">
      <div class="flex items-center gap-3 text-[11px] text-zinc-400 dark:text-zinc-500">
        {#if templates.form}
          <span><kbd class="font-mono">Ctrl+S</kbd> Save</span>
          <span><kbd class="font-mono">Esc</kbd> Cancel</span>
        {:else}
          <span><kbd class="font-mono">↑↓</kbd> Navigate</span>
          <span><kbd class="font-mono">Enter</kbd> Create</span>
          <span><kbd class="font-mono">Esc</kbd> Close</span>
        {/if}
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          disabled={templates.isBusy}
          onclick={templates.cancel}
          class="rounded-md px-3 py-1.5 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Cancel
        </button>
        {#if templates.form}
          <button
            type="button"
            disabled={!templates.canSave}
            onclick={() => void templates.save()}
            class="rounded-md bg-blue-600 px-3.5 py-1.5 font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save
          </button>
        {/if}
        <button
          type="button"
          disabled={!selectedTemplate || templates.isBusy || templates.form !== null}
          data-testid="template-create-btn"
          onclick={triggerCreate}
          class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {templates.isBusy && !templates.form && !templates.toDelete ? "Creating…" : "Create Document…"}
        </button>
      </div>
    </div>
  </div>
</div>
