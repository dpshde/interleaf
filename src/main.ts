import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { App } from "./App";
import { initInterleafWasm } from "./core/wasm-bridge";
import "./styles.css";

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app mount container");
}

const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
void initInterleafWasm().then(() => {
  if (pathname === "/landing") {
    void import("./landing/landing-page").then(({ mountLandingPage }) => {
      mountLandingPage(root);
    });
  } else if (pathname === "/graph" || pathname === "/preview/graph") {
    document.title = "Interleaf — Graph View";
    void import("./extensions/graph-view").then(({ mountGraphView }) => {
      mountGraphView(root);
    });
  } else {
    root.innerHTML = "";
    Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root)));
  }
});
