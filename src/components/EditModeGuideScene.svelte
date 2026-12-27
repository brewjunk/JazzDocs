<script module lang="ts">
  export type GuideScene = "text" | "draw" | "insert" | "edit" | "save";
</script>

<script lang="ts">
  /** A small looping picture of what the tools do. Without motion it shows the finished result. */
  let { scene }: { scene: GuideScene } = $props();

  const BRUSH = "M176 92C214 80 256 104 344 88";
  const SIGNATURE =
    "M186 182c12-44 32-48 26-12-4 26-24 22-10-4 14-24 28-10 20 6-6 14 8 12 18-4 8-14 18-14 13 2-4 14 12 12 22-2 9-13 19-12 14 2-3 11 16 8 44-10";
</script>

{#snippet line(y: number, width = 176)}
  <rect x="172" {y} {width} height="6" rx="3" class="fill-zinc-200" />
{/snippet}

{#snippet pointer()}
  <path d="M0 0l15 11.5-7.2 1.7L4.6 20z" class="fill-zinc-900 stroke-white" stroke-width="1.6" stroke-linejoin="round" />
{/snippet}

{#snippet keycap(x: number, label: string, width: number)}
  <rect {x} y="96" {width} height="32" rx="8" class="fill-zinc-300 dark:fill-zinc-950" />
  <g class="key">
    <rect {x} y="92" {width} height="32" rx="8" class="fill-white stroke-zinc-300 dark:fill-zinc-800 dark:stroke-zinc-600" />
    <text x={x + width / 2} y="112.5" text-anchor="middle" font-size="12" font-weight="600" class="fill-zinc-700 dark:fill-zinc-200">{label}</text>
  </g>
{/snippet}

<svg viewBox="0 0 520 240" aria-hidden="true" class="block h-full w-full select-none">
  <circle cx="92" cy="206" r="86" class="fill-white/50 dark:fill-white/[0.03]" />
  <circle cx="432" cy="52" r="64" class="fill-white/50 dark:fill-white/[0.03]" />

  <rect x="150" y="32" width="220" height="230" rx="10" class="paper fill-white" />
  <rect x="172" y="54" width="92" height="9" rx="4.5" class="fill-zinc-300" />

  {#if scene === "text"}
    {#each [84, 100, 116, 132, 148, 164, 180, 196, 212] as y (y)}
      {@render line(y, y === 148 ? 124 : 176)}
    {/each}
    <rect x="169" y="79" width="182" height="16" rx="3" fill="#F4D06F" class="mark mark-1 mix-blend-multiply" />
    <rect x="172" y="125" width="176" height="2.5" rx="1.25" fill="#3B82F6" class="mark mark-2" />
    <rect x="169" y="150" width="130" height="2.5" rx="1.25" fill="#DC2626" class="mark mark-3" />
    <g class="text-pointer">{@render pointer()}</g>
  {:else if scene === "draw"}
    {#each [84, 100, 116, 132, 212] as y (y)}{@render line(y)}{/each}
    <path d={BRUSH} pathLength="1" fill="none" stroke="#FF3EB5" stroke-width="22" stroke-linecap="round" class="drawn drawn-brush mix-blend-multiply" />
    <path d={SIGNATURE} pathLength="1" fill="none" stroke="#2563EB" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" class="drawn drawn-ink" />
    <g class="pen pen-1" style={`offset-path: path("${BRUSH}");`}>
      <path d="M0 0l5-14 20-20 9 9-20 20z" class="fill-zinc-900 stroke-white" stroke-width="1.6" stroke-linejoin="round" />
    </g>
    <g class="pen pen-2" style={`offset-path: path("${SIGNATURE}");`}>
      <path d="M0 0l5-14 20-20 9 9-20 20z" class="fill-blue-600 stroke-white" stroke-width="1.6" stroke-linejoin="round" />
    </g>
  {:else if scene === "insert"}
    {#each [84, 100] as y (y)}{@render line(y, 118)}{/each}
    {#each [116, 172, 188, 204] as y (y)}{@render line(y, y === 116 ? 176 : 82)}{/each}
    <g class="pop pop-1">
      <path d="M314 74h32v21l-11 11h-21z" fill="#F4D06F" />
      <path d="M346 95h-11v11z" fill="#D9AE3C" />
      <path d="M320 83h20M320 90h12" stroke="#7A5C10" stroke-width="2" stroke-linecap="round" />
    </g>
    <g class="pop pop-2">
      <rect x="172" y="132" width="104" height="28" rx="5" class="fill-emerald-50 stroke-emerald-500" stroke-width="1.5" />
      <text x="224" y="150.5" text-anchor="middle" font-size="13" font-weight="600" class="fill-emerald-800">Looks good!</text>
    </g>
    <g class="pop pop-3">
      <rect x="266" y="168" width="84" height="56" rx="6" class="fill-sky-200" />
      <circle cx="286" cy="184" r="6" class="fill-amber-300" />
      <path d="M266 212l22-20 14 12 20-22 28 28v8a6 6 0 0 1-6 6h-72a6 6 0 0 1-6-6z" class="fill-emerald-500" />
    </g>
    <g class="insert-pointer">{@render pointer()}</g>
  {:else if scene === "edit"}
    {#each [80, 160, 176, 192, 208] as y (y)}{@render line(y, y === 176 ? 140 : 176)}{/each}
    <rect x="166" y="100" width="188" height="42" rx="6" class="fill-violet-50 stroke-violet-400" stroke-width="1.5" stroke-dasharray="5 4" />
    <g font-size="20" font-weight="600" class="fill-zinc-800">
      <text x="180" y="128" textLength="50" lengthAdjust="spacingAndGlyphs">Hello</text>
      <text x="238" y="128" textLength="58" lengthAdjust="spacingAndGlyphs" class="old-word">world</text>
      <text x="238" y="128" textLength="50" lengthAdjust="spacingAndGlyphs" class="new-word fill-violet-700">Jazz!</text>
    </g>
    <rect x="0" y="110" width="2" height="23" rx="1" class="caret fill-violet-600" />
    <g class="edit-pointer">{@render pointer()}</g>
  {:else}
    {#each [84, 100, 116, 212] as y (y)}{@render line(y)}{/each}
    <rect x="169" y="79" width="182" height="16" rx="3" fill="#F4D06F" class="mix-blend-multiply" />
    <path d="M172 138c10-8 14 8 24 0s14 8 24 0 14 8 24 0 14 8 24 0" fill="none" stroke="#2563EB" stroke-width="2.5" stroke-linecap="round" />
    <g class="keys-undo">
      {@render keycap(30, "Ctrl", 46)}
      {@render keycap(82, "Z", 34)}
    </g>
    <g class="keys-save">
      {@render keycap(404, "Ctrl", 46)}
      {@render keycap(456, "S", 34)}
    </g>
    <text x="73" y="150" text-anchor="middle" font-size="12" font-weight="500" class="fill-zinc-500 dark:fill-zinc-400">Undo</text>
    <text x="447" y="150" text-anchor="middle" font-size="12" font-weight="500" class="fill-zinc-500 dark:fill-zinc-400">Save</text>
    <g class="saved">
      <circle cx="260" cy="180" r="25" class="fill-emerald-500" />
      <path d="M249 181l8 8 15-17" pathLength="1" fill="none" stroke="white" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" class="check" />
    </g>
  {/if}
</svg>

<style>
  .paper {
    filter: drop-shadow(0 8px 18px rgb(24 24 27 / 0.14));
  }

  /* Everything loops over the same time, so that the pointer stays with what it does. */
  .mark,
  .drawn,
  .pen,
  .pop,
  .text-pointer,
  .insert-pointer,
  .edit-pointer,
  .old-word,
  .new-word,
  .caret,
  .key,
  .saved,
  .check {
    animation: 6s ease-in-out infinite both;
  }

  /* Mark up text */
  .mark {
    transform-box: fill-box;
    transform-origin: left;
  }
  .mark-1 {
    animation-name: mark-1;
  }
  .mark-2 {
    animation-name: mark-2;
  }
  .mark-3 {
    animation-name: mark-3;
  }
  .text-pointer {
    transform: translate(299px, 153px);
    animation-name: text-pointer;
  }
  @keyframes mark-1 {
    0%, 6% { transform: scaleX(0); opacity: 1; }
    24%, 92% { transform: scaleX(1); opacity: 1; }
    98%, 100% { transform: scaleX(1); opacity: 0; }
  }
  @keyframes mark-2 {
    0%, 32% { transform: scaleX(0); opacity: 1; }
    48%, 92% { transform: scaleX(1); opacity: 1; }
    98%, 100% { transform: scaleX(1); opacity: 0; }
  }
  @keyframes mark-3 {
    0%, 56% { transform: scaleX(0); opacity: 1; }
    70%, 92% { transform: scaleX(1); opacity: 1; }
    98%, 100% { transform: scaleX(1); opacity: 0; }
  }
  @keyframes text-pointer {
    0%, 6% { transform: translate(169px, 89px); }
    24%, 26% { transform: translate(351px, 89px); }
    32% { transform: translate(172px, 126px); }
    48%, 50% { transform: translate(348px, 126px); }
    56% { transform: translate(169px, 151px); }
    70%, 92% { transform: translate(299px, 151px); }
    100% { transform: translate(169px, 89px); }
  }

  /* Draw anywhere */
  .drawn {
    stroke-dasharray: 1;
  }
  .drawn-brush {
    opacity: 0.42;
    animation-name: drawn-brush;
  }
  .drawn-ink {
    animation-name: drawn-ink;
  }
  .pen {
    offset-rotate: 0deg;
    offset-distance: 100%;
  }
  .pen-1 {
    opacity: 0;
    animation-name: pen-1;
  }
  .pen-2 {
    animation-name: pen-2;
  }
  @keyframes drawn-brush {
    0%, 5% { stroke-dashoffset: 1; opacity: 0; }
    6% { stroke-dashoffset: 1; opacity: 0.42; }
    30%, 92% { stroke-dashoffset: 0; opacity: 0.42; }
    98%, 100% { stroke-dashoffset: 0; opacity: 0; }
  }
  @keyframes drawn-ink {
    0%, 41% { stroke-dashoffset: 1; opacity: 0; }
    42% { stroke-dashoffset: 1; opacity: 1; }
    76%, 92% { stroke-dashoffset: 0; opacity: 1; }
    98%, 100% { stroke-dashoffset: 0; opacity: 0; }
  }
  @keyframes pen-1 {
    0% { offset-distance: 0%; opacity: 0; }
    4%, 6% { offset-distance: 0%; opacity: 1; }
    30%, 33% { offset-distance: 100%; opacity: 1; }
    37%, 100% { offset-distance: 100%; opacity: 0; }
  }
  @keyframes pen-2 {
    0%, 36% { offset-distance: 0%; opacity: 0; }
    40%, 42% { offset-distance: 0%; opacity: 1; }
    76%, 92% { offset-distance: 100%; opacity: 1; }
    98%, 100% { offset-distance: 100%; opacity: 0; }
  }

  /* Add something new */
  .pop {
    transform-box: fill-box;
    transform-origin: center;
  }
  .pop-1 {
    animation-name: pop-1;
  }
  .pop-2 {
    animation-name: pop-2;
  }
  .pop-3 {
    animation-name: pop-3;
  }
  .insert-pointer {
    transform: translate(322px, 200px);
    animation-name: insert-pointer;
  }
  @keyframes pop-1 {
    0%, 14% { transform: scale(0); opacity: 1; }
    19% { transform: scale(1.12); opacity: 1; }
    22%, 92% { transform: scale(1); opacity: 1; }
    98%, 100% { transform: scale(1); opacity: 0; }
  }
  @keyframes pop-2 {
    0%, 38% { transform: scale(0); opacity: 1; }
    43% { transform: scale(1.06); opacity: 1; }
    46%, 92% { transform: scale(1); opacity: 1; }
    98%, 100% { transform: scale(1); opacity: 0; }
  }
  @keyframes pop-3 {
    0%, 62% { transform: scale(0); opacity: 1; }
    67% { transform: scale(1.08); opacity: 1; }
    70%, 92% { transform: scale(1); opacity: 1; }
    98%, 100% { transform: scale(1); opacity: 0; }
  }
  @keyframes insert-pointer {
    0% { transform: translate(400px, 150px); }
    11% { transform: translate(332px, 92px); }
    14% { transform: translate(332px, 92px) scale(0.82); }
    17%, 24% { transform: translate(332px, 92px); }
    35% { transform: translate(262px, 148px); }
    38% { transform: translate(262px, 148px) scale(0.82); }
    41%, 48% { transform: translate(262px, 148px); }
    59% { transform: translate(322px, 200px); }
    62% { transform: translate(322px, 200px) scale(0.82); }
    65%, 92% { transform: translate(322px, 200px); }
    100% { transform: translate(400px, 150px); }
  }

  /* Change the text */
  .old-word {
    opacity: 0;
    animation-name: old-word;
  }
  .new-word {
    animation-name: new-word;
  }
  .caret {
    transform: translateX(290px);
    animation-name: caret;
  }
  .edit-pointer {
    transform: translate(330px, 146px);
    animation-name: edit-pointer;
  }
  @keyframes old-word {
    0%, 24% { clip-path: inset(0 0 0 0); opacity: 1; animation-timing-function: steps(5, end); }
    44% { clip-path: inset(0 100% 0 0); opacity: 1; }
    45%, 95% { clip-path: inset(0 100% 0 0); opacity: 0; }
    96% { clip-path: inset(0 0 0 0); opacity: 0; }
    100% { clip-path: inset(0 0 0 0); opacity: 1; }
  }
  @keyframes new-word {
    0%, 50% { clip-path: inset(0 100% 0 0); opacity: 1; animation-timing-function: steps(5, end); }
    72%, 91% { clip-path: inset(0 0 0 0); opacity: 1; }
    95%, 100% { clip-path: inset(0 0 0 0); opacity: 0; }
  }
  @keyframes caret {
    0%, 14% { transform: translateX(298px); opacity: 0; animation-timing-function: step-end; }
    15%, 24% { transform: translateX(298px); opacity: 1; animation-timing-function: steps(5, end); }
    44%, 50% { transform: translateX(238px); opacity: 1; animation-timing-function: steps(5, end); }
    72% { transform: translateX(290px); opacity: 1; animation-timing-function: step-end; }
    78% { transform: translateX(290px); opacity: 0; animation-timing-function: step-end; }
    84% { transform: translateX(290px); opacity: 1; animation-timing-function: step-end; }
    91%, 100% { transform: translateX(290px); opacity: 0; }
  }
  @keyframes edit-pointer {
    0% { transform: translate(380px, 180px); }
    11% { transform: translate(312px, 122px); }
    14% { transform: translate(312px, 122px) scale(0.82); }
    17% { transform: translate(312px, 122px); }
    24%, 92% { transform: translate(330px, 146px); }
    100% { transform: translate(380px, 180px); }
  }

  /* Undo and save */
  .keys-undo .key {
    animation-name: press-undo;
  }
  .keys-save .key {
    animation-name: press-save;
  }
  .saved {
    transform-box: fill-box;
    transform-origin: center;
    animation-name: saved;
  }
  .check {
    stroke-dasharray: 1;
    animation-name: check;
  }
  @keyframes press-undo {
    0%, 8%, 18%, 100% { transform: translateY(0); }
    12%, 14% { transform: translateY(4px); }
  }
  @keyframes press-save {
    0%, 34%, 44%, 100% { transform: translateY(0); }
    38%, 40% { transform: translateY(4px); }
  }
  @keyframes saved {
    0%, 42% { transform: scale(0); opacity: 1; }
    48% { transform: scale(1.12); opacity: 1; }
    52%, 92% { transform: scale(1); opacity: 1; }
    98%, 100% { transform: scale(1); opacity: 0; }
  }
  @keyframes check {
    0%, 48% { stroke-dashoffset: 1; }
    58%, 100% { stroke-dashoffset: 0; }
  }

  @media (prefers-reduced-motion: reduce) {
    * {
      animation: none !important;
    }
  }
</style>
