// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { backend, issue, ISSUES, renderApp, selected, STATUSES, useBackend } from "../testing";

useBackend();

const list = () => screen.getByRole("listbox", { name: "My issues" });
const title = (name: RegExp) => screen.getByRole("button", { name });
const shownKeys = () =>
  within(list())
    .queryAllByRole("option")
    .map((row) => row.textContent?.match(/DEMO-\d+/)?.[0]);
const closeDialog = () =>
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));

test("collapses a status with a click and remembers it for the list", async () => {
  const user = await renderApp();
  await user.click(title(/To Do 1/));

  expect(shownKeys()).toEqual(["DEMO-2", "DEMO-4", "DEMO-1"]);
  expect(title(/To Do 1/).ariaExpanded).toBe("false");
  expect(document.activeElement).toBe(list());
  await user.keyboard("jj");
  expect(selected()).toContain("DEMO-1");

  cleanup();
  await renderApp();
  expect(shownKeys()).toEqual(["DEMO-2", "DEMO-4", "DEMO-1"]);
  await user.click(title(/To Do 1/));
  expect(shownKeys()).toEqual(["DEMO-2", "DEMO-4", "DEMO-3", "DEMO-1"]);
});

test("selects the closest issue when the group of the selected one collapses", async () => {
  backend.issues = [issue(5, "Boil the water", "toDo"), ...ISSUES];
  const user = await renderApp();
  await user.keyboard("j");
  expect(selected()).toContain("DEMO-4");

  await user.click(title(/In Progress 2/));
  expect(selected()).toContain(shownKeys()[0]);
  await user.keyboard("{End}");
  expect(selected()).toContain("DEMO-1");
  const above = shownKeys().at(-2);
  await user.click(title(/Done 1/));
  expect(selected()).toContain(above);
});

test("collapses groups with the keyboard and finds the way back", async () => {
  const user = await renderApp();
  await user.keyboard("g{Enter}{ArrowDown}{Enter}{ArrowDown}{Enter}");
  closeDialog();
  expect(shownKeys()).toEqual([]);
  expect(screen.queryByText("No issue matches the filter")).toBeNull();
  await user.keyboard("j{Enter} ");
  expect(screen.queryByRole("article")).toBeNull();

  await user.keyboard("gexpand{Enter}");
  closeDialog();
  expect(shownKeys()).toHaveLength(4);
});

test("keeps the open issue when its group collapses", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: ISSUES[1].summary });

  await user.click(title(/In Progress 2/));
  screen.getByRole("heading", { name: ISSUES[1].summary });
  await user.keyboard("j");
  await screen.findByRole("heading", { name: "Descale the kettle" });
});

test("says where an issue is after its status leads to a collapsed group", async () => {
  const user = await renderApp();
  await user.click(title(/Done 1/));

  await user.keyboard("s");
  await screen.findByRole("option", { name: "Done" });
  await user.keyboard("done{Enter}");

  await screen.findByText('DEMO-2 is now in the collapsed group "Done"');
  await waitFor(() => expect(shownKeys()).toEqual(["DEMO-4", "DEMO-3"]));
  expect(backend.requests).toEqual([["2", { field: "status", value: STATUSES[2] }]]);
});

test("has nothing to collapse without groups", async () => {
  localStorage.setItem("arrangement:mine", JSON.stringify({ sort: "key", group: "none" }));
  const user = await renderApp();
  await user.keyboard("g");
  expect(screen.queryByRole("dialog")).toBeNull();
});
