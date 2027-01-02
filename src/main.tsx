import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { applyAppearance } from "./setup/appearance";
import { logAllErrors } from "./shared/errors";
import { IS_MAC, SYSTEM } from "./shared/system";
import { App } from "./shell/App";

if (!IS_MAC) document.documentElement.dataset.system = SYSTEM;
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
