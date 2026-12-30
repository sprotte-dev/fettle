// @vitest-environment jsdom
import { expect, test } from "vitest";
import { ACTION_IDS, ACTIONS } from "./actions";
import { GROUPS } from "../shell/Shortcuts";
import { keyLabel, matchesKey } from "./keys";

const press = (key: string, modifiers: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { key, ...modifiers });

test("no key belongs to two actions", () => {
  // A text field handles its key itself and may share it.
  const keys = ACTION_IDS.flatMap((id) => (ACTIONS[id].prepare && ACTIONS[id].keys) || []);
  expect(new Set(keys).size).toBe(keys.length);
  for (const shortcut of keys) {
    const parts = shortcut.split("+");
    const event = press(parts.pop()!, {
      metaKey: parts.includes("mod"),
      ctrlKey: parts.includes("ctrl"),
      shiftKey: parts.includes("shift"),
    });
    expect(keys.filter((other) => matchesKey(event, other))).toEqual([shortcut]);
  }
});

test("the overview shows every action with a key once", () => {
  const shown = GROUPS.flatMap(([, ids]) => ids);
  expect(shown.sort()).toEqual(ACTION_IDS.filter((id) => ACTIONS[id].keys).sort());
});

test("a key needs exactly its own modifiers", () => {
  expect(matchesKey(press("k", { metaKey: true }), "mod+k")).toBe(true);
  expect(matchesKey(press("k"), "mod+k")).toBe(false);
  expect(matchesKey(press("k", { metaKey: true }), "k")).toBe(false);
  expect(matchesKey(press("S"), "s")).toBe(true);
  expect(matchesKey(press("ArrowRight", { shiftKey: true }), "shift+ArrowRight")).toBe(true);
  expect(matchesKey(press("?", { shiftKey: true }), "?")).toBe(true);
  expect(matchesKey(press("?"), "?")).toBe(true);
  expect(keyLabel("mod+k")).toBe("⌘K");
});
