// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Watching } from "../backend";
import { backend, ISSUES, openIssue, renderApp, useBackend } from "../testing";

useBackend();

const button = (name: string) => screen.findByRole("button", { name });

function setWatching(watching: Watching | null) {
  backend.issues = ISSUES.map((issue) => ({ ...issue, watching }));
}

test("the page of an issue shows who watches it, and a click or a key changes that", async () => {
  setWatching({ isWatching: false, count: 0 });
  const user = await openIssue();

  await user.click(await button("Watch (nobody watches this yet)"));
  await screen.findByText("Watching DEMO-2");
  await button("Stop watching (1 person watches this)");

  // Holding the key down changes it only once.
  await user.keyboard("{Shift>}{S>3/}{/Shift}");
  await screen.findByText("No longer watching DEMO-2");
  await button("Watch (nobody watches this yet)");
  expect(backend.requests).toEqual([
    ["2", { field: "watching", value: true }],
    ["2", { field: "watching", value: false }],
  ]);
});

test("the menu of a row, Cmd+K and the list of keys have it too", async () => {
  const user = await renderApp();
  const row = await screen.findByRole("option", { name: /Descale the kettle/ });
  await user.pointer({ keys: "[MouseRight]", target: row });
  await user.click(await screen.findByRole("menuitem", { name: /^Watch or stop watching/ }));
  await screen.findByText("Watching DEMO-3");

  await user.keyboard("{Meta>}k{/Meta}");
  await user.keyboard("stop watching{Enter}");
  await waitFor(() => expect(backend.requests).toHaveLength(2));
  await user.keyboard("?");
  await screen.findByText("Watch or stop watching");
});

test("nothing of it appears where nobody can watch issues", async () => {
  setWatching(null);
  backend.hasWatching = false;
  const user = await openIssue();
  await screen.findByText("Description 2");
  expect(screen.queryByRole("button", { name: /watch/i })).toBeNull();
  await user.keyboard("{Shift>}S{/Shift}");

  const row = await screen.findByRole("option", { name: /Descale the kettle/ });
  await user.pointer({ keys: "[MouseRight]", target: row });
  const open = await screen.findByRole("menuitem", { name: /^Open ↵/ });
  expect(screen.queryByRole("menuitem", { name: /watch/i })).toBeNull();
  expect(backend.requests).toEqual([]);

  await user.click(open);
  await user.keyboard("?");
  await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  expect(screen.queryByText(/watch/i)).toBeNull();
});
