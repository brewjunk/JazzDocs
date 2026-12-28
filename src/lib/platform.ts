/** Whether JazzDocs runs on Linux, where WebKitGTK shows it instead of WebView2. */
export function isLinux(userAgent: string = navigator.userAgent): boolean {
  return /\bLinux\b/.test(userAgent);
}
