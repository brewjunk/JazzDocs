<script lang="ts">
  import { parentFolder } from "../lib/paths";

  /** A Document's file name after its folder, which tells files with the same name apart. */
  interface Props {
    title: string;
    /** Null for a Document that is not saved yet. */
    path: string | null;
  }

  let { title, path }: Props = $props();

  const folder = $derived(path ? parentFolder(path) : "");
</script>

{#if folder}<span class="font-normal opacity-60">{folder}</span>{/if}{title}
