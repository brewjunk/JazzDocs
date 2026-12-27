const HIDDEN_STORAGE_KEY = "jazzdocs.hideEditModeGuide";

/** The guide to the tools of Edit Mode. It opens with Edit Mode until the user turns that off. */
export class EditModeGuide {
  private open = $state(false);
  private hidden = $state(false);

  get isOpen(): boolean {
    return this.open;
  }

  /** Whether the user no longer wants the guide to open with Edit Mode. */
  get isHidden(): boolean {
    return this.hidden;
  }

  show = (): void => {
    this.readChoice();
    this.open = true;
  };

  showWithEditMode(): void {
    this.readChoice();
    if (!this.hidden) this.open = true;
  }

  close = (): void => {
    this.open = false;
  };

  setHidden = (hidden: boolean): void => {
    this.hidden = hidden;
    try {
      if (hidden) window.localStorage.setItem(HIDDEN_STORAGE_KEY, "1");
      else window.localStorage.removeItem(HIDDEN_STORAGE_KEY);
    } catch {
      // The choice then only lasts as long as this window.
    }
  };

  /** Another window may have changed the choice. */
  private readChoice(): void {
    try {
      this.hidden = window.localStorage.getItem(HIDDEN_STORAGE_KEY) === "1";
    } catch {
      // Keep what the user chose in this window.
    }
  }
}
