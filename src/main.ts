import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/newsreader";
import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { createTauriIpc } from "./lib/tauriIpc";

const target = document.getElementById("app");
if (!target) {
  throw new Error("Missing #app mount point");
}

mount(App, {
  target,
  props: {
    ipc: createTauriIpc(),
  },
});
