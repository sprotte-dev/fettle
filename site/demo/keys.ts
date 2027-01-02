// Browsers keep some keys for themselves, or do something else with them when Fettle does not need
// them right now.
import { ACTIONS, isActionKey, type ActionId } from "../../src/shared/actions";
import { TEXT_FIELDS } from "../../src/shared/keys";

/** No page ever gets these. The mouse works, and tooltips must not promise a key. */
const TAKEN: ActionId[] = ["newTab", "closeTab", "nextTab", "previousTab"];
/** Firefox opens a private window. */
if (navigator.userAgent.includes("Firefox")) TAKEN.push("jiraFilters");

/** Otherwise, the browser would leave the demo or save the page when there is nothing to do. */
const KEPT: ActionId[] = ["back", "forward", "saveFilter"];

export function adaptKeys() {
  for (const id of TAKEN) ACTIONS[id].keys = undefined;
  window.addEventListener("keydown", (event) => {
    // The arrows move the cursor there.
    const isWriting = event.target instanceof Element && event.target.closest(TEXT_FIELDS);
    if (isWriting && event.key.startsWith("Arrow")) return;
    if (KEPT.some((id) => isActionKey(event, id))) event.preventDefault();
  });
}
