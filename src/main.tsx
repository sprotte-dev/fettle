import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { applyAppearance } from "./setup/appearance";
import { logAllErrors } from "./shared/errors";
import { IS_WINDOWS } from "./shared/system";
import { App } from "./shell/App";

if (IS_WINDOWS) document.documentElement.dataset.system = "windows";
applyAppearance();
logAllErrors();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.VITE_MEASURE === "1") {
  void import("./measure").then(({ measure }) => measure());
}
