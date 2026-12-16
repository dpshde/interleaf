import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app mount container");
}

const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
if (pathname === "/graph" || pathname === "/preview/graph") {
  document.title = "Interleaf — Graph View";
  void import("./extensions/graph-preview").then(({ mountGraphPreview }) => {
    mountGraphPreview(root);
  });
} else {
  // Mount immediately on frame 0 — WASM, extra chapters, KJV, and syntax tools load strictly on demand
  root.innerHTML = "";
  Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root)));
}
