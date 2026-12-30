// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import {
  backend,
  finishSync,
  ISSUES,
  makeNarrow,
  plain,
  renderApp,
  SAM,
  selected,
  useBackend,
} from "../testing";

useBackend();

test("opens an issue next to the list, switches to the next one and closes it", async () => {
  const user = await renderApp();

  await user.keyboard("{Enter}");
  screen.getByRole("heading", { name: "Kettle does not whistle" });
  await screen.findByText("Description 2");
  expect(screen.getAllByRole("option")).toHaveLength(4);

  await user.keyboard("j");
  screen.getByRole("heading", { name: "Label the tea tins" });
  expect(selected()).toContain("DEMO-4");
  await screen.findByText("Description 4");

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("article")).toBeNull();
  expect(selected()).toContain("DEMO-4");
  expect(document.activeElement).toBe(screen.getByRole("listbox"));
});

test("leaves the arrow keys to the list after a click and to the issue after Enter", async () => {
  const user = await renderApp();

  await user.click(screen.getByText("Label the tea tins"));
  screen.getByRole("article", { name: "DEMO-4" });
  await user.keyboard("{ArrowDown}");
  screen.getByRole("article", { name: "DEMO-3" });

  await user.keyboard("{Enter}{ArrowDown}");
  screen.getByRole("article", { name: "DEMO-3" });
});

test("covers the list in a small window", async () => {
  makeNarrow();
  const user = await renderApp();

  await user.keyboard("{Enter}");
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
  // There is no other view than the full one.
  expect(screen.queryByRole("button", { name: "Full view" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "‹ My issues" }));

  expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
  expect(screen.queryByRole("article")).toBeNull();
});

test("covers the list in the full view and still moves through it", async () => {
  const user = await renderApp();

  await user.keyboard("{Enter}{Enter}");
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
  await user.keyboard("j");
  const article = screen.getByRole("article", { name: "DEMO-4" });
  expect(document.activeElement).toBe(article);
  await user.keyboard("f");
  expect(screen.queryByRole("search")).toBeNull();

  await user.keyboard("{Escape}");
  screen.getByRole("article", { name: "DEMO-4" });
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("article")).toBeNull();
  expect(selected()).toContain("DEMO-4");
});

test("does not go on to the full view while Enter is held down", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter>3/}");
  screen.getByRole("article", { name: "DEMO-2" });
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
});

test("opens the full view straight from the list and leads back to it", async () => {
  const user = await renderApp();

  await user.keyboard("z");
  screen.getByRole("article", { name: "DEMO-2" });
  await user.click(screen.getByRole("button", { name: "‹ My issues" }));
  expect(screen.queryByRole("article")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("listbox"));

  // The next issue starts next to the list again.
  await user.keyboard("{Enter}");
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
  await user.click(screen.getByRole("button", { name: "Full view" }));
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Full view" }));
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
});

test("closes an open issue that is no longer saved", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");

  backend.issues = ISSUES.filter((issue) => issue.id !== "2");
  fireEvent.focus(window);

  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  await user.keyboard("{ArrowDown}");
  expect(screen.queryByRole("article")).toBeNull();
});

test("shows a change from a sync in the open issue", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByText("Description 2");

  backend.issues = ISSUES.map((issue) => ({ ...issue, summary: `${issue.summary}!` }));
  await finishSync({ changed: { issues: ["2"], lists: [] } });

  await screen.findByRole("heading", { name: "Kettle does not whistle!" });
});

test("loads the details that are missing and never calls them empty", async () => {
  backend.notLoaded.add("2");
  backend.loadError = "Could not reach Jira.";
  const user = await renderApp();

  await user.keyboard("{Enter}");
  await screen.findByText("Loading");
  await screen.findByText(/Could not reach Jira/);
  expect(screen.queryByText("No description")).toBeNull();

  backend.loadError = undefined;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Description 2");
  expect(screen.queryByText(/Could not reach Jira/)).toBeNull();
  expect(backend.loaded).toEqual(["2"]);
});

test("keeps only issues that stay open", async () => {
  const user = await renderApp();

  await user.keyboard("{Enter}j");
  await waitFor(() => expect(backend.kept).toEqual(["4"]));
});

test("shows an empty assignee picker without a synced account", async () => {
  const user = await renderApp();
  backend.session = { ...backend.session, account: null, user: null };
  await user.keyboard("a");
  await screen.findByText("Nobody else can be assigned");
});

test("assigns an open issue, keeps it open and continues with the next one", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByText("Description 2");

  await user.keyboard("a");
  await screen.findByRole("dialog", { name: "Assign DEMO-2" });
  await screen.findByText("Sam Potter");
  await user.keyboard("{ArrowDown}{Enter}");

  // It belongs to someone else now, so it leaves the list.
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
  expect(backend.requests).toEqual([["2", { field: "assignee", value: SAM }]]);
  screen.getByRole("article", { name: "DEMO-2" });
  await user.keyboard("j");
  screen.getByRole("article", { name: "DEMO-4" });
});

test("changes a field with a click in the open issue", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");

  await user.click(screen.getByRole("button", { name: "High" }));
  await user.click(await screen.findByText("Highest"));

  await screen.findByRole("button", { name: "Highest" });
  expect(backend.requests).toEqual([
    ["2", { field: "priority", value: { id: "1", name: "Highest" } }],
  ]);
});

test("adds a comment and keeps an unfinished one", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByText("Description 2");

  await user.keyboard("c");
  await user.keyboard("The jug is fine{Meta>}{Enter}{/Meta}");

  await screen.findByText("The jug is fine");
  await screen.findByText("Not sent yet");
  expect(backend.requests).toEqual([
    ["2", { field: "comment", value: { body: plain("The jug is fine") } }],
  ]);

  // Leaving the field makes the shortcuts work again.
  await user.keyboard("jk{Escape}");
  await user.keyboard("j");
  await screen.findByText("Description 4");
  await user.keyboard("k");
  await screen.findByText("Description 2");
  expect(screen.getByRole("textbox").textContent).toBe("jk");
});

test("keeps the text of a comment that could not be saved", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByText("Description 2");
  await user.keyboard("c");

  await user.keyboard("Too much{Meta>}{Enter}{/Meta}");

  await screen.findByText("The disk is full");
  expect(screen.getByRole("textbox").textContent).toBe("Too much");
});
