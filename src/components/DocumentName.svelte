<script lang="ts">
  import { parentFolder } from "../lib/paths";

  /** A Document's file name after its folder, which tells files with the same name apart. */
  interface Props {
    title: string;
    /** Null for a Document that is not saved yet. */
    path: string | null;
    /** Shortens the file name before the folder when there is little room. */
    keepFolder?: boolean;
  }

  let { title, path, keepFolder = false }: Props = $props();

  const folder = $derived(path ? parentFolder(path) : "");
</script>

<span class="flex min-w-0">
  {#if folder}<span class={`max-w-40 truncate font-normal opacity-60 ${keepFolder ? "" : "shrink-[4]"}`}>{folder}</span>{/if}<span class={`truncate ${keepFolder ? "shrink-[4]" : ""}`}>{title}</span>
</span>
