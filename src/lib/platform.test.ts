import { describe, expect, it } from "vitest";
import { isLinux } from "./platform";

describe("isLinux", () => {
  it("tells WebKitGTK from WebView2", () => {
    const webKitGtk =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
    const webView2 =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
    expect(isLinux(webKitGtk)).toBe(true);
    expect(isLinux(webView2)).toBe(false);
  });
});
