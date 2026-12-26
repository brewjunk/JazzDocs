<script lang="ts">
  import { onMount } from "svelte";
  import { modalBackdrop, modalPop } from "../lib/motion";

  interface Props {
    currentVersion: string;
    onOpenExternalUrl: (url: string) => void;
    onClose: () => void;
  }

  let { currentVersion, onOpenExternalUrl, onClose }: Props = $props();

  type UpdateStatus =
    | { kind: "checking" }
    | { kind: "upToDate"; latestVersion: string }
    | { kind: "available"; latestVersion: string; releaseUrl: string; notes: string }
    | { kind: "error"; message: string };

  let status = $state<UpdateStatus>({ kind: "checking" });

  const LATEST_API_URL =
    "https://api.github.com/repos/brewjunk/JazzDocs/releases/latest";
  const RELEASES_PAGE_URL = "https://github.com/brewjunk/JazzDocs/releases";

  function parseSemver(v: string): [number, number, number] {
    const cleaned = v.trim().replace(/^v/i, "").split("-")[0] ?? "0.0.0";
    const parts = cleaned.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  }

  function isNewerVersion(latest: string, current: string): boolean {
    const [la, lb, lc] = parseSemver(latest);
    const [ca, cb, cc] = parseSemver(current);
    if (la !== ca) return la > ca;
    if (lb !== cb) return lb > cb;
    return lc > cc;
  }

  async function checkNow() {
    status = { kind: "checking" };
    try {
      const response = await fetch(LATEST_API_URL, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) {
        throw new Error(`GitHub returned status ${response.status}`);
      }
      const data = (await response.json()) as {
        tag_name?: string;
        html_url?: string;
        body?: string;
      };
      const tag = (data.tag_name ?? "").trim();
      const latestVersion = tag.replace(/^v/i, "") || currentVersion;
      if (isNewerVersion(latestVersion, currentVersion)) {
        status = {
          kind: "available",
          latestVersion,
          releaseUrl: data.html_url || RELEASES_PAGE_URL,
          notes: (data.body ?? "").trim(),
        };
      } else {
        status = { kind: "upToDate", latestVersion };
      }
    } catch (err) {
      status = {
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Could not reach GitHub Releases.",
      };
    }
  }

  onMount(() => {
    void checkNow();
  });
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div
    transition:modalPop
    role="dialog"
    aria-modal="true"
    aria-label="Check for Updates"
    tabindex="-1"
    data-testid="update-modal"
    class="w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <div class="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
      <h2 class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
        Check for Updates
      </h2>
      <button
        type="button"
        aria-label="Close Check for Updates"
        onclick={onClose}
        class="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        &#x2715;
      </button>
    </div>

    <div class="px-5 py-5 text-xs text-zinc-700 dark:text-zinc-300">
      {#if status.kind === "checking"}
        <p class="text-zinc-500 dark:text-zinc-400">
          Checking GitHub Releases…
        </p>
      {:else if status.kind === "upToDate"}
        <p class="font-medium text-zinc-900 dark:text-zinc-100">
          You're up to date.
        </p>
        <p class="mt-1 text-zinc-500 dark:text-zinc-400">
          JazzDocs v{currentVersion} is the latest release.
        </p>
      {:else if status.kind === "available"}
        <p class="font-medium text-zinc-900 dark:text-zinc-100">
          JazzDocs v{status.latestVersion} is available.
        </p>
        <p class="mt-1 text-zinc-500 dark:text-zinc-400">
          You're currently running v{currentVersion}.
        </p>
        {#if status.notes}
          <div class="mt-3 max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-zinc-200/80 bg-zinc-50 p-2.5 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
            {status.notes}
          </div>
        {/if}
      {:else}
        <p class="font-medium text-zinc-900 dark:text-zinc-100">
          Couldn't check for updates.
        </p>
        <p class="mt-1 text-zinc-500 dark:text-zinc-400">
          {status.message}
        </p>
      {/if}
    </div>

    <div class="flex items-center justify-end gap-2 border-t border-zinc-200 px-5 py-3 text-xs dark:border-zinc-800">
      {#if status.kind === "available"}
        <button
          type="button"
          onclick={onClose}
          class="rounded-md px-3 py-1.5 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Later
        </button>
        <button
          type="button"
          onclick={() => {
            if (status.kind === "available") {
              onOpenExternalUrl(status.releaseUrl);
            }
          }}
          class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Download v{status.latestVersion}
        </button>
      {:else if status.kind === "error"}
        <button
          type="button"
          onclick={() => onOpenExternalUrl(RELEASES_PAGE_URL)}
          class="rounded-md px-3 py-1.5 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Open Releases
        </button>
        <button
          type="button"
          onclick={() => void checkNow()}
          class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Retry
        </button>
      {:else}
        <button
          type="button"
          onclick={onClose}
          class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Close
        </button>
      {/if}
    </div>
  </div>
</div>
