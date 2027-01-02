// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Board, Status } from "../backend";
import {
  backend,
  finishSync,
  issue,
  known,
  renderApp,
  selected,
  STATUSES,
  useBackend,
} from "../testing";

useBackend();

const REVIEW: Status = { id: "4", name: "In Review", category: "inProgress" };
const [TO_DO, DOING, DONE] = STATUSES;
const KITCHEN: Board = {
  id: "1",
  name: "Kitchen",
  projectId: "1",
  kind: "kanban",
  columns: [TO_DO, DOING, REVIEW, DONE].map(({ id, name }) => ({ name, statusIds: [id] })),
  sprints: [],
  swimlanes: null,
};

beforeEach(() => {
  backend.issues = [
    issue(1, "Order more tea", "done"),
    issue(2, "Kettle does not whistle", "inProgress"),
    issue(3, "Descale the kettle", "toDo"),
    { ...issue(4, "Label the tea tins", "inProgress"), status: REVIEW },
  ];
  backend.statuses = [TO_DO, DOING, REVIEW, DONE].map(known);
  backend.projects = [
    { id: "1", key: "KITCHEN", name: "Kitchen", isChosen: true, boards: [], releases: [] },
  ];
  backend.lists = { "project:1": ["1", "2", "3", "4"] };
  backend.projectBoards = { "1": KITCHEN };
});

const groups = () =>
  [...document.querySelectorAll("main .group")].map((row) => row.textContent.replace(/ \d+$/, ""));
const dialog = () => screen.getByRole("dialog", { name: "Arrange statuses" });
const offered = () =>
  within(dialog())
    .getAllByRole("option")
    .map((row) => row.textContent);

async function openDialog() {
  const user = await renderApp();
  await user.keyboard("v");
  await user.click(screen.getByRole("option", { name: "Arrange statuses" }));
  within(dialog()).getByRole("listbox", { name: "Statuses" });
  return user;
}

test("puts the statuses in order by keyboard and keeps the order after a restart", async () => {
  const user = await openDialog();
  expect(offered()).toEqual(["In Progress", "In Review", "To Do", "Done"]);

  await user.keyboard(
    "{ArrowDown}{Shift>}{ArrowUp}{ArrowUp}{/Shift}{End}{Shift>}{ArrowUp}{/Shift}",
  );
  const order = ["In Review", "In Progress", "Done", "To Do"];
  expect(offered()).toEqual(order);
  // The list behind it follows at once and starts with its first issue.
  expect(groups()).toEqual(order);
  expect(
    screen
      .getByRole("listbox", { name: "My issues", hidden: true })
      .getAttribute("aria-activedescendant"),
  ).toMatch(/-4$/);
  await waitFor(() => expect(backend.statusOrder?.map(({ name }) => name)).toEqual(order));
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();

  cleanup();
  await renderApp();
  expect(groups()).toEqual(order);
});

test("every list, dashboard, filter and project board has the same order", async () => {
  backend.statusOrder = [REVIEW, DONE, TO_DO, DOING].map(known);
  backend.dashboards = [
    { id: "1", name: "Today", columns: [[{ source: { kind: "project", id: "1" }, rows: 5 }], []] },
  ];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kitchen" }));
  const order = ["In Review", "Done", "To Do", "In Progress"];
  await waitFor(() => expect(groups()).toEqual(order));

  await user.keyboard("f");
  await user.click(screen.getByRole("button", { name: "Status" }));
  const picker = within(screen.getByRole("dialog", { name: "Status" }));
  expect(picker.getAllByRole("option").map((row) => row.textContent)).toEqual(order);
  await user.click(screen.getByRole("button", { name: "Board" }));

  // A board still leads from open to done.
  await screen.findByRole("group", { name: "To Do, 1" });
  const columns = [...document.querySelectorAll("[data-column]")].map((column) =>
    column.getAttribute("aria-label"),
  );
  expect(columns).toEqual(["To Do, 1", "In Review, 1", "In Progress, 1", "Done, 1"]);

  await user.click(screen.getByRole("button", { name: "Today" }));
  const tile = await screen.findByRole("listbox", { name: "Kitchen" });
  const rows = within(tile).getAllByRole("option");
  expect(rows.map((row) => row.querySelector(".key")!.textContent)).toEqual([
    "DEMO-4",
    "DEMO-1",
    "DEMO-3",
    "DEMO-2",
  ]);
});

test("moves a status with the mouse", async () => {
  Element.prototype.setPointerCapture = () => {};
  await openDialog();
  // jsdom has no layout, so every gap says where it is.
  for (const gap of dialog().querySelectorAll<HTMLElement>("[data-gap]")) {
    gap.getBoundingClientRect = () => new DOMRect(0, Number(gap.dataset.gap) * 30, 300, 0);
  }
  const row = within(dialog()).getByRole("option", { name: "In Progress" });
  fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(row, { buttons: 1, clientX: 10, clientY: 88 });
  expect(document.querySelector("[data-over]")!.getAttribute("data-gap")).toBe("3");
  fireEvent.pointerUp(window, { clientX: 10, clientY: 88 });

  await waitFor(() => expect(offered()).toEqual(["In Review", "To Do", "In Progress", "Done"]));
  expect(groups()).toEqual(offered());
});

test("goes back to the default", async () => {
  backend.statusOrder = [DONE, TO_DO, REVIEW, DOING].map(known);
  const user = await openDialog();
  expect(offered()[0]).toBe("Done");

  await user.click(within(dialog()).getByRole("button", { name: "Reset" }));
  expect(offered()).toEqual(["In Progress", "In Review", "To Do", "Done"]);
  await waitFor(() => expect(backend.statusOrder).toEqual([]));
  expect(within(dialog()).queryByRole("button", { name: "Reset" })).toBeNull();
});

test("an edit or a new status keeps the selected issue, and so does an open one", async () => {
  backend.statusOrder = [DOING, REVIEW, TO_DO, DONE].map(known);
  const user = await renderApp();
  await user.keyboard("jj");
  expect(selected()).toContain("DEMO-3");
  await user.keyboard("p");
  await user.click(await screen.findByRole("option", { name: "Low" }));
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  backend.statuses = [...backend.statuses, known({ id: "9", name: "New", category: "toDo" })];
  await finishSync({ changed: { issues: [], lists: [{ kind: "mine" }] } });
  expect(selected()).toContain("DEMO-3");

  await user.keyboard("{Enter}v");
  await user.click(await screen.findByRole("option", { name: "Arrange statuses" }));
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
  expect(groups()[0]).toBe("In Review");
  expect(selected()).toContain("DEMO-3");
});

test("says when the order could not be saved", async () => {
  const user = await openDialog();
  backend.onSave = () => {
    throw "The disk is full";
  };
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
  await screen.findByText("The order of the statuses could not be saved: The disk is full");
  expect(groups()[0]).toBe("In Review");
});

test("a page comes back where the user has left it, unless its groups have moved since", async () => {
  localStorage.setItem("arrangement:mine", JSON.stringify({ sort: "updated", group: "none" }));
  const user = await renderApp();
  const go = (name: string) => user.click(screen.getByRole("button", { name }));
  const list = () => document.querySelector("main [role=listbox]")!;
  const cards = (name: string) => screen.getByRole("group", { name }).querySelector(".cards")!;
  fireEvent.scroll(list(), { target: { scrollTop: 40 } });
  await go("Kitchen");
  await user.click(await screen.findByRole("button", { name: "Board" }));
  await screen.findByRole("group", { name: "In Progress, 1" });
  fireEvent.scroll(cards("In Progress, 1"), { target: { scrollTop: 60 } });

  await go("My issues");
  expect(list().scrollTop).toBe(40);
  await go("Kitchen");
  expect(cards("In Progress, 1").scrollTop).toBe(60);

  await go("My issues");
  backend.statuses = [TO_DO, REVIEW, DOING, DONE].map(known);
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  await go("Kitchen");
  expect(cards("In Review, 1").scrollTop).toBe(0);
  expect(cards("In Progress, 1").scrollTop).toBe(0);
  await go("My issues");
  expect(list().scrollTop).toBe(40);
});

test("a status that a sync removes under the mouse cannot be dragged", async () => {
  await openDialog();
  const row = within(dialog()).getByRole("option", { name: "Done" });
  fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10 });
  backend.statuses = [TO_DO, DOING, REVIEW].map(known);
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  fireEvent.pointerMove(dialog(), { buttons: 1, clientX: 10, clientY: 88 });

  expect(document.querySelector("[data-dragging]")).toBeNull();
  expect(offered()).toEqual(["In Progress", "In Review", "To Do"]);
});

test("a status that is renamed meanwhile stays selected and can still be dropped", async () => {
  Element.prototype.setPointerCapture = () => {};
  const user = await openDialog();
  for (const gap of dialog().querySelectorAll<HTMLElement>("[data-gap]")) {
    gap.getBoundingClientRect = () => new DOMRect(0, Number(gap.dataset.gap) * 30, 300, 0);
  }
  const row = within(dialog()).getByRole("option", { name: "In Review" });
  fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 40 });
  fireEvent.pointerMove(row, { buttons: 1, clientX: 10, clientY: 88 });
  backend.statuses = [TO_DO, DOING, { ...REVIEW, name: "Checking" }, DONE].map(known);
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  // The list stays under the mouse when reading it again fails.
  backend.statusesError = "The database is locked.";
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  fireEvent.pointerMove(row, { buttons: 1, clientX: 10, clientY: 90 });
  fireEvent.pointerUp(window, { clientX: 10, clientY: 90 });
  expect(offered()).toEqual(["In Progress", "To Do", "Checking", "Done"]);

  await user.keyboard("{Shift>}{ArrowUp}{/Shift}");
  expect(offered()).toEqual(["In Progress", "Checking", "To Do", "Done"]);
});
