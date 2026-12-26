import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { CdpClient, sleep } from "./cdpClient";

export type DialogQueueKind = "saveMarkdown" | "savePdf";

export interface RunningAppInstance {
  readonly child: ChildProcess;
  readonly cdp: CdpClient;
  readonly port: number;
  queueDialog(kind: DialogQueueKind, value: string | null): Promise<void>;
  closeCleanly(): Promise<void>;
  killUncleanly(): Promise<void>;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate local TCP port"));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export function resolveJazzDocsBinary(): string {
  const override = process.env.JAZZDOCS_E2E_BINARY?.trim();
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(`JAZZDOCS_E2E_BINARY does not exist: ${override}`);
    }
    return override;
  }

  const releaseExe = path.resolve(
    process.cwd(),
    "src-tauri",
    "target",
    "release",
    "jazzdocs.exe",
  );
  if (fs.existsSync(releaseExe)) {
    return releaseExe;
  }

  throw new Error(
    `Compiled JazzDocs binary not found at ${releaseExe}. Run "npm run build:e2e" first.`,
  );
}

function waitForExit(child: ChildProcess, timeoutMs = 15_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for JazzDocs PID ${child.pid} to exit`));
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function forceKillProcessTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process may already be gone.
  }
}

export class JazzDocsE2eWorkspace {
  readonly rootDir: string;
  readonly appDataDir: string;
  readonly webviewDataDir: string;
  readonly docsDir: string;
  readonly binaryPath: string;
  private activeInstance: RunningAppInstance | null = null;

  constructor(binaryPath = resolveJazzDocsBinary()) {
    this.binaryPath = binaryPath;
    this.rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "jazzdocs-e2e-"));
    this.appDataDir = path.join(this.rootDir, "app-data");
    this.webviewDataDir = path.join(this.rootDir, "webview2-data");
    this.docsDir = path.join(this.rootDir, "docs");
    fs.mkdirSync(this.appDataDir, { recursive: true });
    fs.mkdirSync(this.webviewDataDir, { recursive: true });
    fs.mkdirSync(this.docsDir, { recursive: true });
  }

  async launch(args: string[] = []): Promise<RunningAppInstance> {
    if (this.activeInstance) {
      await this.activeInstance.killUncleanly();
      this.activeInstance = null;
    }

    const port = await allocateFreePort();
    const stderrChunks: string[] = [];

    const child = spawn(this.binaryPath, args, {
      cwd: this.rootDir,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
      env: {
        ...process.env,
        JAZZDOCS_APP_DATA_DIR: this.appDataDir,
        WEBVIEW2_USER_DATA_FOLDER: this.webviewDataDir,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
      },
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk.toString("utf8"));
    });

    let cdp: CdpClient;
    try {
      cdp = await CdpClient.connect(port, 25_000);
      await cdp.installCspViolationListener();
      // Wait for Svelte app & titlebar to mount completely.
      await cdp.waitFor(
        `Boolean(document.querySelector('header nav[aria-label="Application menu"]'))`,
        { timeoutMs: 20_000, description: "JazzDocs titlebar mount" },
      );
    } catch (err) {
      let pageDiag = "";
      try {
        // Best-effort diagnostics if CDP connected before mount timed out.
        const targetsRes = await fetch(`http://127.0.0.1:${port}/json`);
        if (targetsRes.ok) {
          pageDiag = `\ntargets: ${await targetsRes.text()}`;
        }
      } catch {
        // Ignore diagnostic fetch errors.
      }
      if (child.pid) {
        forceKillProcessTree(child.pid);
      }
      const stderr = stderrChunks.join("").trim();
      throw new Error(
        `${err instanceof Error ? err.message : String(err)}${stderr ? `\nstderr: ${stderr}` : ""}${pageDiag}`,
      );
    }

    const instance: RunningAppInstance = {
      child,
      cdp,
      port,
      async queueDialog(kind: DialogQueueKind, value: string | null): Promise<void> {
        await cdp.evaluate(
          `(() => {
            const g = globalThis;
            g.__JAZZDOCS_E2E_DIALOG_QUEUE__ = g.__JAZZDOCS_E2E_DIALOG_QUEUE__ || {};
            g.__JAZZDOCS_E2E_DIALOG_QUEUE__[${JSON.stringify(kind)}] =
              g.__JAZZDOCS_E2E_DIALOG_QUEUE__[${JSON.stringify(kind)}] || [];
            g.__JAZZDOCS_E2E_DIALOG_QUEUE__[${JSON.stringify(kind)}].push(${JSON.stringify(value)});
          })()`,
        );
      },
      closeCleanly: async (): Promise<void> => {
        try {
          await cdp.clickButton("Close", { exact: true, timeoutMs: 3_000 });
          const hasUnsavedModal = await cdp
            .evaluate<boolean>(
              `Boolean(document.querySelector('[data-testid="unsaved-changes-modal"]'))`,
            )
            .catch(() => false);
          if (hasUnsavedModal) {
            await cdp.clickButton("Ignore Changes", {
              exact: true,
              timeoutMs: 2_000,
            });
          }
        } catch {
          try {
            await cdp.evaluate("window.close()");
          } catch {
            // Window may already be closing.
          }
        }
        cdp.close();
        try {
          await waitForExit(child, 10_000);
        } catch {
          if (child.pid) forceKillProcessTree(child.pid);
          await waitForExit(child, 5_000).catch(() => {});
        }
        if (this.activeInstance === instance) {
          this.activeInstance = null;
        }
        // Give Windows a brief moment to release the single-instance mutex & WebView2 locks.
        await sleep(300);
      },
      killUncleanly: async (): Promise<void> => {
        cdp.close();
        if (child.pid) {
          forceKillProcessTree(child.pid);
        }
        await waitForExit(child, 10_000).catch(() => {});
        if (this.activeInstance === instance) {
          this.activeInstance = null;
        }
        // Give Windows a brief moment to release the single-instance mutex & WebView2 locks.
        await sleep(400);
      },
    };

    this.activeInstance = instance;
    return instance;
  }

  async dispose(): Promise<void> {
    if (this.activeInstance) {
      await this.activeInstance.killUncleanly();
      this.activeInstance = null;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.rmSync(this.rootDir, { recursive: true, force: true });
        return;
      } catch {
        await sleep(250);
      }
    }
  }
}
