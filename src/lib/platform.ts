/** Whether JazzDocs can print and share here. Linux has neither yet. */
export function canPrintAndShare(): boolean {
  return !isLinux();
}

/** What the system calls the place for deleted files. */
export function trashName(): string {
  return isLinux() ? "Trash" : "Recycle Bin";
}

/** Whether JazzDocs runs on Linux, where WebKitGTK shows it instead of WebView2. */
export function isLinux(userAgent: string = navigator.userAgent): boolean {
  return /\bLinux\b/.test(userAgent);
}
