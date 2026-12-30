import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { applyAppearance } from "./setup/appearance";
import { App } from "./shell/App";

applyAppearance();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.VITE_MEASURE === "1") {
  void import("./measure").then(({ measure }) => measure());
}
