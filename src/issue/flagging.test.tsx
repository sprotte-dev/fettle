// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { backend, flagged, ISSUES, openIssue, renderApp, useBackend } from "../testing";

useBackend();

const button = (name: string) => screen.findByRole("button", { name });

function setImpediment(impediment: boolean | null) {
  backend.issues = ISSUES.map((issue) => ({ ...issue, impediment }));
}

test("a click or a key on the page of an issue flags it and removes the flag", async () => {
  setImpediment(false);
  const user = await openIssue();

  await user.click(await button("Flag as impediment"));
  await screen.findByText("Flagged DEMO-2");
  await button("Flagged, remove flag");

  // Holding the key down changes it only once.
  await user.keyboard("{x>3/}");
  await screen.findByText("Removed the flag of DEMO-2");
  await button("Flag as impediment");
  expect(backend.requests).toEqual([
    ["2", flagged(true)],
    ["2", flagged(false)],
  ]);
});

test("the menu of a row, Cmd+K and the key in a list flag an issue too", async () => {
  setImpediment(false);
  const user = await renderApp();
  const row = await screen.findByRole("option", { name: /Descale the kettle/ });
  await user.pointer({ keys: "[MouseRight]", target: row });
  await user.click(await screen.findByRole("menuitem", { name: /^Flag or remove flag/ }));
  await screen.findByText("Flagged DEMO-3");

  await user.keyboard("{Meta>}k{/Meta}");
  await user.keyboard("remove flag{Enter}");
  await waitFor(() => expect(backend.requests).toHaveLength(2));
  await user.keyboard("x");
  await waitFor(() => expect(backend.requests).toHaveLength(3));
});

test("nothing offers it where Jira does not allow it", async () => {
  setImpediment(null);
  const user = await openIssue();
  await screen.findByText("Description 2");
  expect(screen.queryByRole("button", { name: /flag/i })).toBeNull();
  await user.keyboard("x");

  const row = await screen.findByRole("option", { name: /Descale the kettle/ });
  await user.pointer({ keys: "[MouseRight]", target: row });
  await screen.findByRole("menuitem", { name: /^Open ↵/ });
  expect(screen.queryByRole("menuitem", { name: /flag/i })).toBeNull();
  expect(backend.requests).toEqual([]);
});
