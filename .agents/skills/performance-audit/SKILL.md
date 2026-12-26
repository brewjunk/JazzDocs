---
name: performance-audit
description: Measure-first performance and memory audit for JazzDocs. Use when diagnosing PDF open/scroll/zoom lockups, UI jank, slow rendering, or high RAM usage.
---

# Performance Audit (JazzDocs)

Measure-first workflow for eliminating UI lockups, speeding up PDF open/scroll/zoom, and cutting total RAM usage (both the Rust process and WebView2 subprocesses) in JazzDocs.

## Primary Priorities

1. **PDF open, scroll & zoom responsiveness** — eliminate UI lockups, worker starvation, and render-queue backlogs.
2. **Memory footprint (Rust + WebView2 total RAM)** — prevent multi-hundred-MB bloat from decoded HiDPI page bitmaps, Base64 PNG strings, retained PDFium documents/pages, and large JS heaps.

## Guardrails

- **Measure first, keep only verified wins**: Every optimization must beat a recorded baseline (timings and/or memory); revert changes that show no measurable gain.
- **Preserve visual fidelity**: Keep PDF pages crisp at HiDPI scale (never degrade final text sharpness or alter PDF page colors in Dark Mode).
- **Bound every cache**: Pair every in-memory cache (rendered pages, text spans, bitmaps, object URLs) with an explicit size/byte cap and cleanup on eviction and tab close.
- **Stay green**: Keep all security boundaries, IPC parity (`src-tauri/src/lib.rs`, `src/lib/ipc.ts`, `src/lib/tauriIpc.ts`, `src/test/fakeIpc.ts`), and `npm run verify` passing.

## 1. Establish a Repeatable Baseline

Build or run a tight, repeatable benchmark covering the reported symptom before editing production code:

- **PDF open / render / text extraction**: Time Rust `AppCore` / `pdf::worker` operations on a representative multi-page or heavy PDF (or seam benchmark in `src-tauri/tests/`).
- **Scroll, zoom, lockups & memory**: Measure main-thread frame/IPC latency, in-flight render concurrency, JS heap + cache bytes, and total working set across **both `jazzdocs.exe` (Rust/PDFium) and its `msedgewebview2.exe` child processes**.

**Done when:** Baseline timings (ms) and memory (Rust MB, WebView2 MB, JS/cache MB, IPC payload bytes) are recorded for the exact slow/high-RAM path.

## 2. Rank Hotspots

Inspect the measured path and list 3–5 falsifiable bottlenecks ranked by impact, checking JazzDocs's primary PDF and shell seams:

1. **PDFium worker contention & lockups** (`src-tauri/src/pdf/worker.rs`, `mod.rs`): Single-threaded worker queue blocking open/search/text-extraction behind queued page renders, or uncancelled stale renders from rapid scroll/zoom.
2. **IPC payload & encoding overhead** (`src-tauri/src/lib.rs`, `src/components/PdfViewer.svelte`): PNG compression level, Base64-in-JSON serialization vs. binary `ipc::Response` + `Blob` object URLs, and main-thread JSON parsing.
3. **Render cache & decoded bitmap memory** (`src/lib/pdfViewport.ts`, `src/components/PdfViewer.svelte`): Entry-count vs. byte-budget eviction (counting decoded RGBA bitmap size `width × height × 4`, not just encoded PNG bytes), HiDPI pixel-width caps, duplicate zoom-level cache entries, `URL.revokeObjectURL` cleanup on eviction/tab close, and releasing offscreen `<img>` elements cleanly.
4. **Rust/PDFium & JS heap retention** (`src-tauri/src/pdf/`, `src/App.svelte`, `src-tauri/src/core.rs`): PDFium document/page retention across tabs, eager JS bundle chunks, oversized reactive clones (`buildRecoverySnapshot`), unthrottled scroll/zoom effects, and 500ms file-polling I/O on large PDFs.

**Done when:** Top bottlenecks are ranked with a clear prediction of which metric each fix will move.

## 3. Implement Top Fixes Directly

Fix the highest-impact bottlenecks one at a time, keeping changes scoped and testable:

- Prioritize eliminating UI lockups (cancelling/superseding stale renders, preventing worker starvation, bounding per-frame work) and cutting peak RAM.
- Add or update focused unit/seam tests beside pure modules (`src/lib/*.test.ts`, `src-tauri/tests/*_seam.rs`) to lock in cache bounds, cancellation, and edge cases.

**Done when:** Top-ranked fixes are implemented cleanly with regression tests.

## 4. Re-Measure & Verify

1. Re-run the exact Step 1 baseline benchmark under the same conditions. Revert any optimization that did not measurably improve latency or memory.
2. Run `npm run verify` and confirm UTF-8 BOM, glossary copy, `svelte-check`, Vitest, Rust clippy, and all Rust seam tests pass.

**Done when:** Improvements are verified against the baseline and `npm run verify` exits `0`.

## 5. Report Before / After Metrics

Present a concise summary:

- **Before / After Table:** Metric (open ms, page render ms, zoom/scroll latency, IPC payload size, RSS/cache MB) → Before → After → Delta.
- **Changes Made:** Bullet list of each kept fix with clickable file links.
- **Next Opportunities:** Any remaining lower-priority bottlenecks worth tackling next.
