import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app mount container");
}

Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root)));
