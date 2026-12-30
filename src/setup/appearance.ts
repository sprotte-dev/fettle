import { showTheme } from "../backend";
import { IS_WINDOWS } from "../shared/system";

/** Belongs to this computer, not to an account. */
const KEY = "appearance";

export type Appearance = "system" | "light" | "dark";

export const appearance = () => (localStorage.getItem(KEY) ?? "system") as Appearance;

/** All colors follow `color-scheme`, see `styles.css`. */
export function applyAppearance() {
  const chosen = appearance();
  document.documentElement.style.colorScheme = chosen === "system" ? "" : chosen;
  // The title bar belongs to Windows. A Mac shows none.
  if (IS_WINDOWS) void showTheme(chosen === "system" ? null : chosen);
}

export function chooseAppearance(chosen: Appearance) {
  localStorage.setItem(KEY, chosen);
  applyAppearance();
}
