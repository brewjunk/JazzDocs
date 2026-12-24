import { EditorView } from "@codemirror/view";

export function replaceRawPaneText(rawPane: HTMLElement, nextText: string): void {
  const view = EditorView.findFromDOM(rawPane);
  if (!view) {
    throw new Error("Expected CodeMirror EditorView on raw split pane");
  }
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: nextText },
    selection: { anchor: nextText.length },
  });
}
