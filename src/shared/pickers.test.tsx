// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { backend, renderApp, selected, STATUSES, useBackend } from "../testing";

useBackend();

const DONE = { id: "10", name: "Fixed" };

test("changes the status of the selected issue from the list", async () => {
  const user = await renderApp();

  await user.keyboard("s");
  const dialog = await screen.findByRole("dialog", { name: "Change status of DEMO-2" });
  await within(dialog).findByText("To Do");
  // The current status is not a choice.
  expect(within(dialog).queryByText("In Progress")).toBeNull();
  await user.keyboard("to{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([["2", { field: "status", value: STATUSES[0] }]]);
  expect(selected()).toContain("DEMO-2");
  const row = screen.getByRole("option", { selected: true });
  expect(within(row).getByRole("img", { name: "To Do" })).toBeTruthy();
});

test("asks for the resolution when Jira requires one", async () => {
  backend.transitions = [
    { to: STATUSES[2], needsInput: false, resolutions: [DONE, { id: "11", name: "Won't do" }] },
  ];
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  expect(backend.requests).toEqual([]);
  await screen.findByRole("dialog", { name: "Resolution for Done" });
  await user.keyboard("fix{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([
    ["2", { field: "status", value: { ...STATUSES[2], resolution: DONE } }],
  ]);
});

test("opens Jira for a status that needs more information", async () => {
  backend.transitions = [{ to: STATUSES[2], needsInput: true, resolutions: [] }];
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByText("Opens in Jira"));

  await waitFor(() =>
    expect(backend.opened).toEqual(["https://example.atlassian.net/browse/DEMO-2"]),
  );
  expect(backend.requests).toEqual([]);
});

test("loads the possible statuses of an issue that is only saved in part", async () => {
  backend.notLoaded.add("2");
  const user = await renderApp();

  await user.keyboard("s");
  await screen.findByText("To Do");

  expect(backend.loaded).toEqual(["2"]);
});

test("finds out what an unknown form requires before it changes the status", async () => {
  backend.transitions = [
    { to: STATUSES[2], needsInput: false, resolutions: [], hasUnknownForm: true },
  ];
  backend.loadError = "Could not reach Jira.";
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  await screen.findByText("Could not reach Jira.");
  expect(backend.requests).toEqual([]);

  backend.loadError = undefined;
  backend.onLoad = () => {
    backend.transitions = [{ to: STATUSES[2], needsInput: false, resolutions: [DONE] }];
  };
  await user.click(screen.getByRole("dialog"));
  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  await screen.findByRole("dialog", { name: "Resolution for Done" });
});
