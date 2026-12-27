type TextInput = HTMLInputElement | HTMLTextAreaElement;

/**
 * Lets the user type on when an input is replaced by another one with the same text. Call it
 * before the change, and the result after it, with the input that is there now.
 */
export function keepTyping(input: TextInput | null): (now: TextInput | null | undefined) => void {
  if (!input || document.activeElement !== input) return () => {};
  const { selectionStart, selectionEnd } = input;
  return (now) => {
    if (!now || document.activeElement === now) return;
    now.focus();
    // Checkboxes and lists have no selection.
    if (typeof selectionStart === "number") now.setSelectionRange(selectionStart, selectionEnd);
  };
}
