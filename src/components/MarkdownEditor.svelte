<script lang="ts">
  interface Props {
    content: string;
  }

  let { content = $bindable() }: Props = $props();
</script>

<div class="mx-auto flex w-full max-w-3xl flex-1 flex-col px-8 py-6">
  <textarea
    aria-label="Markdown Document editor"
    bind:value={content}
    placeholder="Start writing Markdown..."
    class="flex-1 resize-none bg-transparent font-mono text-sm leading-relaxed text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-600"
  ></textarea>
</div>
