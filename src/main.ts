import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { App } from "./App";
import { initInterleafWasm } from "./core/wasm-bridge";
import "./styles.css";

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app mount container");
}

void initInterleafWasm().then(async () => {
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/preview/graph") {
    document.title = "Interleaf — Graph Preview (UI Extension)";
    const { mountGraphPreview } = await import("./extensions/graph-preview");
    mountGraphPreview(root);
    return;
  }
  // Clear prerendered no-JS fallback before mounting the live Effect UI tree
  root.innerHTML = "";
  Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root)));
});
