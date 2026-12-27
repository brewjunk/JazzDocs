<script lang="ts">
  import { onMount } from "svelte";
  import { modalBackdrop, modalPop } from "../lib/motion";
  import EditModeGuideScene, { type GuideScene } from "./EditModeGuideScene.svelte";
  import PdfToolIcon, { type PdfToolIconName } from "./PdfToolIcon.svelte";

  interface Props {
    /** Whether the guide no longer opens with Edit Mode. */
    hidden: boolean;
    onSetHidden: (hidden: boolean) => void;
    onClose: () => void;
  }

  interface Step {
    scene: GuideScene;
    title: string;
    text: string;
    tools: { icon: PdfToolIconName; label: string }[];
    /** The color the ribbon uses for these tools. */
    backdrop: string;
    chip: string;
  }

  let { hidden, onSetHidden, onClose }: Props = $props();

  const STEPS: Step[] = [
    {
      scene: "text",
      title: "Mark up text",
      text: "Pick a tool, then drag across the words you want to mark.",
      tools: [
        { icon: "highlight", label: "Highlight" },
        { icon: "underline", label: "Underline" },
        { icon: "strikethrough", label: "Strikethrough" },
      ],
      backdrop: "from-amber-200/80 to-amber-50 dark:from-amber-900/50 dark:to-zinc-900",
      chip: "bg-amber-100/80 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
    },
    {
      scene: "draw",
      title: "Draw anywhere",
      text: "Brush color over anything, or write by hand. Hold Shift for a straight line.",
      tools: [
        { icon: "highlightBrush", label: "Highlight Brush" },
        { icon: "ink", label: "Freehand Ink" },
      ],
      backdrop: "from-sky-200/80 to-sky-50 dark:from-sky-900/50 dark:to-zinc-900",
      chip: "bg-sky-100/80 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
    },
    {
      scene: "insert",
      title: "Add something new",
      text: "Click the page to pin a Note or place a Text Box, or insert an image or signature.",
      tools: [
        { icon: "note", label: "Pin Note" },
        { icon: "textBox", label: "Text Box" },
        { icon: "image", label: "Insert Image" },
      ],
      backdrop: "from-emerald-200/80 to-emerald-50 dark:from-emerald-900/50 dark:to-zinc-900",
      chip: "bg-emerald-100/80 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
    },
    {
      scene: "edit",
      title: "Change the words",
      text: "Pick Edit Text, click a block of text on the page and type.",
      tools: [{ icon: "editText", label: "Edit Text" }],
      backdrop: "from-violet-200/80 to-violet-50 dark:from-violet-900/50 dark:to-zinc-900",
      chip: "bg-violet-100/80 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
    },
    {
      scene: "save",
      title: "Undo and save",
      text: "Take back any step, and save when you are happy. Use Select to change or delete what you added.",
      tools: [{ icon: "select", label: "Select" }],
      backdrop: "from-zinc-200 to-zinc-50 dark:from-zinc-700/60 dark:to-zinc-900",
      chip: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
    },
  ];

  let index = $state(0);
  let dialog = $state<HTMLElement | null>(null);
  let nextButton = $state<HTMLButtonElement | null>(null);
  const step = $derived(STEPS[index]);
  const isLast = $derived(index === STEPS.length - 1);

  onMount(() => nextButton?.focus());

  function showStep(next: number) {
    index = Math.min(Math.max(next, 0), STEPS.length - 1);
  }

  function handleNext() {
    if (isLast) onClose();
    else showStep(index + 1);
  }

  function handleKeydown(event: KeyboardEvent) {
    switch (event.key) {
      case "Escape":
        onClose();
        break;
      case "ArrowRight":
        showStep(index + 1);
        break;
      case "ArrowLeft":
        showStep(index - 1);
        break;
      case "Delete":
      case "Backspace":
        // They would delete what is selected on the page behind the guide.
        break;
      case "Tab": {
        const controls = [...(dialog?.querySelectorAll<HTMLElement>("button:enabled, input") ?? [])];
        const edge = event.shiftKey ? controls[0] : controls[controls.length - 1];
        if (document.activeElement !== edge) return;
        (event.shiftKey ? controls[controls.length - 1] : controls[0]).focus();
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
  onmousedown={(e) => {
    // Keep the text that is selected on the page, and the focus in the guide.
    e.preventDefault();
  }}
>
  <div
    bind:this={dialog}
    transition:modalPop
    role="dialog"
    aria-modal="true"
    aria-label="Edit Mode Guide"
    tabindex="-1"
    data-testid="edit-mode-guide"
    onkeydown={handleKeydown}
    class="relative flex max-h-full w-full max-w-[520px] select-none flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-black/5 dark:bg-zinc-900 dark:ring-white/10"
  >
    <div class={`aspect-[520/240] min-h-0 w-full bg-linear-to-b ${step.backdrop}`}>
      {#key index}
        <div class="scene h-full"><EditModeGuideScene scene={step.scene} /></div>
      {/key}
    </div>

    <div aria-live="polite" class="shrink-0 px-8 pt-5 text-center">
      <h2 class="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
        {step.title}
      </h2>
      <p class="mx-auto mt-1.5 min-h-10 max-w-sm text-balance text-[13px] leading-5 text-zinc-500 dark:text-zinc-400">
        {step.text}
      </p>
      <ul aria-label="Tools" class="mt-3 flex justify-center gap-2">
        {#each step.tools as tool (tool.icon)}
          <li class={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${step.chip}`}>
            <PdfToolIcon name={tool.icon} />
            {tool.label}
          </li>
        {/each}
      </ul>
    </div>

    <div class="mt-5 flex shrink-0 items-center justify-center gap-1">
      {#each STEPS as { title, scene }, i (scene)}
        <button
          type="button"
          aria-label={`Step ${i + 1} of ${STEPS.length}: ${title}`}
          aria-current={i === index ? "step" : undefined}
          onclick={() => showStep(i)}
          class="group p-1"
        >
          <span
            class={`block h-1.5 rounded-full transition-all duration-200 ${
              i === index
                ? "w-5 bg-zinc-900 dark:bg-zinc-100"
                : "w-1.5 bg-zinc-300 group-hover:bg-zinc-400 dark:bg-zinc-700 dark:group-hover:bg-zinc-500"
            }`}
          ></span>
        </button>
      {/each}
    </div>

    <div class="flex shrink-0 items-center justify-between px-6 pb-5 pt-4 text-xs">
      <label class="flex cursor-pointer items-center gap-2 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200">
        <input
          type="checkbox"
          checked={hidden}
          onchange={(e) => onSetHidden(e.currentTarget.checked)}
          class="h-3.5 w-3.5 cursor-pointer accent-zinc-900 dark:accent-zinc-100"
        />
        Don't show this again
      </label>
      <div class="flex items-center gap-1.5">
        {#if index > 0}
          <button
            type="button"
            onclick={() => showStep(index - 1)}
            class="rounded-full px-4 py-2 font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Back
          </button>
        {/if}
        <button
          bind:this={nextButton}
          type="button"
          onclick={handleNext}
          class="min-w-20 rounded-full bg-zinc-900 px-5 py-2 font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
        >
          {isLast ? "Done" : "Next"}
        </button>
      </div>
    </div>

    <button
      type="button"
      aria-label="Close Edit Mode Guide"
      onclick={onClose}
      class="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/80 text-zinc-600 shadow-sm transition-colors hover:bg-white hover:text-zinc-900 dark:bg-zinc-800/80 dark:text-zinc-300 dark:hover:bg-zinc-700 dark:hover:text-white"
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" class="h-3.5 w-3.5">
        <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
      </svg>
    </button>
  </div>
</div>

<style>
  .scene {
    animation: scene-in 260ms ease-out;
  }
  @keyframes scene-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .scene {
      animation: none;
    }
  }
</style>
