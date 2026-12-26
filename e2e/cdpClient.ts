interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface PendingCommand {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  description?: string;
}

export interface ShortcutOptions {
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface Point {
  x: number;
  y: number;
}

const SPECIAL_KEY_MAP: Record<string, { key: string; code: string; vk: number }> = {
  Enter: { key: "Enter", code: "Enter", vk: 13 },
  "0": { key: "0", code: "Digit0", vk: 48 },
};

function resolveKeyDescriptor(rawKey: string): {
  key: string;
  code: string;
  vk: number;
} {
  if (SPECIAL_KEY_MAP[rawKey]) {
    return SPECIAL_KEY_MAP[rawKey];
  }
  if (rawKey.length === 1 && /^[a-zA-Z]$/.test(rawKey)) {
    const upper = rawKey.toUpperCase();
    return {
      key: rawKey,
      code: `Key${upper}`,
      vk: upper.charCodeAt(0),
    };
  }
  return {
    key: rawKey,
    code: rawKey,
    vk: rawKey.charCodeAt(0),
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCommand>();
  private readonly cspViolations: string[] = [];
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      let msg: CdpMessage;
      try {
        msg = JSON.parse(raw) as CdpMessage;
      } catch {
        return;
      }
      if (typeof msg.id !== "number") {
        this.recordEvent(msg.method, msg.params);
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
      } else {
        entry.resolve(msg.result ?? {});
      }
    });

    ws.addEventListener("close", () => {
      this.closed = true;
      for (const [, entry] of this.pending) {
        entry.reject(new Error("CDP WebSocket closed before command completed"));
      }
      this.pending.clear();
    });
  }

  static async connect(port: number, timeoutMs = 20_000): Promise<CdpClient> {
    const deadline = Date.now() + timeoutMs;
    let lastError = "no target found";

    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json`);
        if (res.ok) {
          const targets = (await res.json()) as CdpTargetInfo[];
          const page = targets.find(
            (t) =>
              t.type === "page" &&
              typeof t.webSocketDebuggerUrl === "string" &&
              t.webSocketDebuggerUrl.length > 0 &&
              !t.url.startsWith("devtools://"),
          );
          if (page?.webSocketDebuggerUrl) {
            const ws = await new Promise<WebSocket>((resolve, reject) => {
              const socket = new WebSocket(page.webSocketDebuggerUrl!);
              const onOpen = () => {
                socket.removeEventListener("error", onErr);
                resolve(socket);
              };
              const onErr = () => {
                socket.removeEventListener("open", onOpen);
                reject(new Error("Failed to open CDP WebSocket"));
              };
              socket.addEventListener("open", onOpen, { once: true });
              socket.addEventListener("error", onErr, { once: true });
            });
            const client = new CdpClient(ws);
            await client.send("Runtime.enable");
            await client.send("Page.enable");
            await client.send("Log.enable");
            return client;
          }
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      await sleep(150);
    }

    throw new Error(
      `Timed out after ${timeoutMs}ms connecting to WebView2 CDP on port ${port}: ${lastError}`,
    );
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error(`CDP client is closed (calling ${method})`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const response = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const exceptionDetails = response.exceptionDetails as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (exceptionDetails) {
      const detail =
        exceptionDetails.exception?.description ??
        exceptionDetails.text ??
        "Runtime evaluation failed";
      throw new Error(`Page evaluation error: ${detail}`);
    }
    const result = response.result as { value?: T } | undefined;
    return result?.value as T;
  }

  async waitFor<T>(
    expression: string,
    options: WaitOptions = {},
  ): Promise<NonNullable<T>> {
    const timeoutMs = options.timeoutMs ?? 15_000;
    const intervalMs = options.intervalMs ?? 100;
    const deadline = Date.now() + timeoutMs;
    let lastErr: unknown = null;

    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate<T>(expression);
        if (value !== null && value !== undefined && value !== false) {
          return value as NonNullable<T>;
        }
      } catch (err) {
        lastErr = err;
      }
      await sleep(intervalMs);
    }

    const desc = options.description ?? expression.slice(0, 120);
    const errSuffix = lastErr ? ` (last error: ${String(lastErr)})` : "";
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${desc}${errSuffix}`);
  }

  async clickPoint({ x, y }: Point): Promise<void> {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  /**
   * Clicks the point that `expression` finds once it has stopped moving. A banner or drawer that
   * is still opening would otherwise push the target away between measuring and clicking.
   */
  private async clickWhenSettled(expression: string, options: WaitOptions): Promise<void> {
    let point = await this.waitFor<Point | null>(expression, options);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(100);
      const next = await this.waitFor<Point | null>(expression, options);
      const hasMoved = Math.abs(next.x - point.x) >= 0.5 || Math.abs(next.y - point.y) >= 0.5;
      point = next;
      if (!hasMoved) break;
    }
    await this.clickPoint(point);
  }

  async clickSelector(selector: string, options: WaitOptions = {}): Promise<void> {
    await this.clickWhenSettled(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`,
      { ...options, description: options.description ?? `clickable ${selector}` },
    );
  }

  async clickButton(
    label: string,
    options: WaitOptions & { role?: string; exact?: boolean } = {},
  ): Promise<void> {
    const role = options.role ?? null;
    const exact = options.exact ?? false;
    await this.clickWhenSettled(
      `(() => {
        const selector = ${JSON.stringify(
          role ? `[role="${role}"]` : "button, [role='menuitem'], [role='menuitemcheckbox']",
        )};
        const target = ${JSON.stringify(label)};
        const exact = ${JSON.stringify(exact)};
        const nodes = Array.from(document.querySelectorAll(selector));
        for (const el of nodes) {
          if (el.hasAttribute("disabled")) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const aria = (el.getAttribute("aria-label") ?? "").trim();
          const text = (el.textContent ?? "").replace(/\\s+/g, " ").trim();
          const matched = exact
            ? aria === target || text === target
            : aria === target || text === target || text.startsWith(target) || aria.includes(target);
          if (matched) {
            el.scrollIntoView({ block: "center", inline: "center" });
            const r2 = el.getBoundingClientRect();
            return { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 };
          }
        }
        return null;
      })()`,
      { ...options, description: options.description ?? `button "${label}"` },
    );
  }

  async typeText(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  async pressShortcut(rawKey: string, opts: ShortcutOptions = {}): Promise<void> {
    const modifiers =
      (opts.alt ? 1 : 0) | (opts.ctrl ? 2 : 0) | (opts.shift ? 8 : 0);
    const desc = resolveKeyDescriptor(rawKey);
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      modifiers,
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.vk,
      nativeVirtualKeyCode: desc.vk,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers,
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.vk,
      nativeVirtualKeyCode: desc.vk,
    });
  }

  async ctrlWheel({ x, y }: Point, deltaY: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      modifiers: 2,
      deltaX: 0,
      deltaY,
    });
  }

  /** Number of times the page has laid out since the Performance domain was enabled. */
  async getLayoutCount(): Promise<number> {
    await this.send("Performance.enable");
    const { metrics } = (await this.send("Performance.getMetrics")) as {
      metrics?: Array<{ name: string; value: number }>;
    };
    const layoutCount = metrics?.find((m) => m.name === "LayoutCount");
    if (!layoutCount) throw new Error("CDP reported no LayoutCount metric");
    return layoutCount.value;
  }

  private recordEvent(method?: string, params?: Record<string, unknown>): void {
    if (!method || !params) return;
    if (method === "Log.entryAdded") {
      const entry = params.entry as { source?: string; level?: string; text?: string } | undefined;
      const text = entry?.text ?? "";
      if (
        entry?.source === "security" ||
        /content security policy/i.test(text)
      ) {
        this.cspViolations.push(`[Log:${entry?.source ?? "unknown"}] ${text}`);
      }
    } else if (method === "Runtime.consoleAPICalled") {
      const args = (params.args as Array<{ value?: unknown; description?: string }> | undefined) ?? [];
      const text = args
        .map((a) => (typeof a.value === "string" ? a.value : a.description ?? ""))
        .join(" ");
      if (/content security policy/i.test(text)) {
        this.cspViolations.push(`[Console:${String(params.type ?? "log")}] ${text}`);
      }
    }
  }

  async installCspViolationListener(): Promise<void> {
    await this.evaluate(`(() => {
      const g = globalThis;
      if (g.__JAZZDOCS_CSP_LISTENER_INSTALLED__) return;
      g.__JAZZDOCS_CSP_LISTENER_INSTALLED__ = true;
      g.__JAZZDOCS_CSP_VIOLATIONS__ = g.__JAZZDOCS_CSP_VIOLATIONS__ || [];
      window.addEventListener("securitypolicyviolation", (event) => {
        g.__JAZZDOCS_CSP_VIOLATIONS__.push(
          event.violatedDirective + " blocked " + (event.blockedURI || "(inline)")
        );
      });
    })()`);
  }

  async getCspViolations(): Promise<string[]> {
    const domViolations = await this.evaluate<string[]>(
      `Array.isArray(globalThis.__JAZZDOCS_CSP_VIOLATIONS__) ? globalThis.__JAZZDOCS_CSP_VIOLATIONS__ : []`,
    );
    return [...this.cspViolations, ...domViolations];
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      try {
        this.ws.close();
      } catch {
        // Ignore close errors during teardown.
      }
    }
  }
}
