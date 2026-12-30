// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, expect, test } from "vitest";
import type { Board, Issue, ListId, Status } from "../backend";
import {
  backend,
  finishSync,
  issue,
  makeNarrow,
  renderApp,
  selected,
  SESSION,
  STATUSES,
  SYNCED,
  useBackend,
} from "../testing";

useBackend();

const REVIEW: Status = { id: "4", name: "In Review", category: "inProgress" };
const FIXED = { id: "10", name: "Fixed" };
const LIST: ListId = { kind: "board", id: "1" };

const BOARD: Board = {
  id: "1",
  name: "Kitchen board",
  projectId: "1",
  kind: "kanban",
  columns: [
    { name: "Backlog", statusIds: [] },
    { name: "Open", statusIds: ["1"] },
    { name: "Doing", statusIds: ["2", "4"] },
    { name: "Finished", statusIds: ["3"] },
  ],
  sprints: [],
  swimlanes: null,
};

const TEA = issue(11, "Order tea", "toDo");
const POT = issue(12, "Warm the pot", "toDo");
const MUG = { ...issue(13, "Find the mug", "inProgress"), status: REVIEW };
const LOST: Issue = {
  ...issue(14, "Lost spoon", "toDo"),
  status: { id: "9", name: "Unknown", category: "toDo" },
};

const to = (status: Status, more = {}) => ({
  to: status,
  needsInput: false,
  resolutions: [],
  fields: [],
  optional: [],
  hasUnknownForm: false,
  ...more,
});

/** Where the mouse is. jsdom has no layout. */
let columnBelow: string | undefined;

beforeAll(() => {
  document.elementFromPoint = () =>
    columnBelow === undefined
      ? null
      : document.querySelector(`[data-column][aria-label="${columnBelow}"]`);
  Element.prototype.setPointerCapture = () => {};
});

beforeEach(() => {
  columnBelow = undefined;
  backend.issues = [...(backend.issues as Issue[]), TEA, POT, MUG, LOST];
  show(BOARD, ["11", "12", "13", "14"]);
});

function show(board: Board, ids: string[]) {
  backend.boards = [board];
  backend.projects = [
    { id: "1", key: "KITCHEN", name: "Kitchen", isChosen: true, boards: [board], releases: [] },
  ];
  backend.lists = { "board:1": ids };
}

async function openBoard(waitForCards = true) {
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kitchen board" }));
  if (waitForCards) await screen.findByRole("listbox", { name: "Kitchen board" });
  return user;
}

async function failBoardRead() {
  const issues = backend.issues;
  backend.issues = new Error("Cannot read board");
  await finishSync({ changed: { lists: [LIST] } });
  backend.issues = issues;
}

const column = (name: string) => screen.getByRole("group", { name });
const keysIn = (name: string) =>
  within(column(name))
    .queryAllByRole("option")
    .map((card) => card.textContent?.match(/DEMO-\d+/)?.[0]);
const card = (key: string) => screen.getByText(key).closest<HTMLElement>("[data-issue]")!;

function grab(key: string) {
  fireEvent.pointerDown(card(key), { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(card(key), { buttons: 1, clientX: 40, clientY: 10 });
}

function releaseOver(name: string | undefined) {
  columnBelow = name;
  fireEvent.pointerMove(window, { buttons: 1, clientX: 60, clientY: 10 });
  fireEvent.pointerUp(window, { clientX: 60, clientY: 10 });
}

/** Releasing the button also makes a click. */
function drop(name: string | undefined) {
  releaseOver(name);
  expect(fireEvent.click(screen.getByRole("listbox", { name: "Kitchen board" }))).toBe(false);
}

test("sorts the issues into the columns and leaves out what is in none", async () => {
  await openBoard();

  expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual([
    "Open, 2",
    "Doing, 1",
    "Finished, 0",
  ]);
  expect(keysIn("Open, 2")).toEqual(["DEMO-11", "DEMO-12"]);
  expect(screen.queryByText("DEMO-14")).toBeNull();
});

test("renders only the visible cards of a full board", async () => {
  const many = Array.from({ length: 1000 }, (_, index) => issue(index + 100, "Tea", "toDo"));
  backend.issues = [...(backend.issues as Issue[]), ...many];
  show(
    BOARD,
    many.map(({ id }) => id),
  );
  backend.states = { "board:1": { ...SYNCED, isShortened: true } };
  await openBoard();

  screen.getByRole("group", { name: "Open, 1000" });
  expect(screen.getAllByRole("option").length).toBeLessThan(20);
  screen.getByText("Only 1,000 issues are shown on this board.");
});

test("moves the selection inside a column and between columns", async () => {
  const user = await openBoard();
  expect(selected()).toContain("DEMO-11");

  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(selected()).toContain("DEMO-12");
  await user.keyboard("{ArrowRight}");
  expect(selected()).toContain("DEMO-13");
  // The next column is empty.
  await user.keyboard("{ArrowRight}");
  expect(selected()).toContain("DEMO-13");
  await user.keyboard("{ArrowLeft}");
  expect(selected()).toContain("DEMO-11");
});

test("ignores card shortcuts while a local read error hides the board", async () => {
  backend.transitions = [to(REVIEW)];
  const user = await openBoard();
  await failBoardRead();
  await screen.findByText("The board could not be loaded");

  await user.keyboard("{ArrowRight}{Shift>}{ArrowRight}{/Shift}p");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(backend.requests).toEqual([]);
  await finishSync({ changed: { lists: [LIST] } });
  expect(selected()).toContain("DEMO-11");
});

test("search cannot move a card hidden by a failed board refresh", async () => {
  backend.transitions = [to(REVIEW)];
  const user = await openBoard();
  await user.keyboard("{Meta>}k{/Meta}");
  await failBoardRead();
  await screen.findByText("The board could not be loaded");

  await user.paste("move right");
  await user.keyboard("{Enter}");
  expect(backend.requests).toEqual([]);
  const search = within(screen.getByRole("dialog", { name: "Search" }));
  expect(search.queryByText("Move card or list right")).toBeNull();
});

test("opens a card with Enter or a click, and the open issue follows the arrows", async () => {
  const user = await openBoard();

  await user.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "Order tea" });
  await user.keyboard("j");
  await screen.findByRole("heading", { name: "Warm the pot" });
  await user.click(card("DEMO-13"));
  await screen.findByRole("heading", { name: "Find the mug" });
  expect(selected()).toContain("DEMO-13");
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Kitchen board" }));
});

test("changes a field with a click on the card and through its menu", async () => {
  const user = await openBoard();

  await user.click(within(card("DEMO-12")).getByText("High"));
  await screen.findByRole("dialog", { name: "Change priority of DEMO-12" });
  await user.click(screen.getByRole("dialog"));
  await user.pointer({ target: card("DEMO-13"), keys: "[MouseRight]" });
  await user.click(screen.getByRole("menuitem", { name: /Change status/ }));
  await screen.findByRole("dialog", { name: "Change status of DEMO-13" });
  expect(screen.queryByRole("article")).toBeNull();
});

test("filters the cards and previews the selected one", async () => {
  const user = await openBoard();

  await user.keyboard("f");
  await user.keyboard("pot{Enter}");
  expect(keysIn("Open, 1")).toEqual(["DEMO-12"]);
  await user.keyboard(" ");
  await screen.findByRole("complementary", { name: "Preview of DEMO-12" });
  await user.keyboard("{Escape}{Escape}");
  expect(keysIn("Open, 2")).toHaveLength(2);
  expect(selected()).toContain("DEMO-12");
});

test("leaves a filter without matching cards by keyboard", async () => {
  const user = await openBoard();
  await user.keyboard("fcoffee{Escape}");
  screen.getByText("No issue matches the filter");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("search")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("listbox"));
});

test("moves a card with Shift and the arrows", async () => {
  backend.transitions = [to(STATUSES[0]), to(REVIEW)];
  const user = await openBoard();

  await user.keyboard("{Shift>}{ArrowLeft}{ArrowRight}{/Shift}");

  await waitFor(() =>
    expect(backend.requests).toEqual([["11", { field: "status", value: REVIEW }]]),
  );
  expect(keysIn("Doing, 2")).toEqual(["DEMO-11", "DEMO-13"]);
  expect(selected()).toContain("DEMO-11");
});

test("moves the open card, but not one behind an issue that covers the board", async () => {
  backend.transitions = [to(REVIEW)];
  const user = await openBoard();
  await user.keyboard("{Enter}");
  await screen.findByRole("article");
  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await waitFor(() => expect(backend.requests).toHaveLength(1));
});

test("does not move a card that the user cannot see", async () => {
  makeNarrow();
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}kitchen board{Enter}");
  await screen.findByRole("listbox", { name: "Kitchen board" });
  await user.keyboard("{Enter}");
  await screen.findByRole("article");
  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  expect(keysIn("Open, 2")).toHaveLength(2);
});

test("asks which status when the column has several", async () => {
  backend.transitions = [to(STATUSES[1]), to(REVIEW), to(STATUSES[2])];
  const user = await openBoard();

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  const dialog = await screen.findByRole("dialog", { name: "Change status of DEMO-11" });
  // The card is already there.
  expect(keysIn("Doing, 2")).toContain("DEMO-11");
  await within(dialog).findByText("In Review");
  expect(within(dialog).getAllByRole("option")).toHaveLength(2);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(keysIn("Open, 2")).toHaveLength(2);

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await screen.findByRole("option", { name: "In Review" });
  await user.keyboard("review{Enter}");
  await waitFor(() =>
    expect(backend.requests).toEqual([["11", { field: "status", value: REVIEW }]]),
  );
});

test("asks for the resolution when Jira requires one", async () => {
  backend.transitions = [to(STATUSES[2], { resolutions: [FIXED] })];
  await openBoard();

  grab("DEMO-13");
  drop("Finished, 0");
  await screen.findByRole("dialog", { name: "Resolution for Done" });
  expect(keysIn("Finished, 1")).toEqual(["DEMO-13"]);
  fireEvent.click(screen.getByRole("option", { name: "Fixed" }));

  await waitFor(() =>
    expect(backend.requests).toEqual([
      ["13", { field: "status", value: { ...STATUSES[2], resolution: FIXED } }],
    ]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(keysIn("Finished, 1")).toEqual(["DEMO-13"]);
});

test("opens Jira for a column that needs more information and puts the card back", async () => {
  backend.transitions = [to(STATUSES[2], { needsInput: true })];
  await openBoard();

  grab("DEMO-13");
  await screen.findByText("Opens in Jira");
  drop("Finished, 0");

  await waitFor(() => expect(backend.opened).toHaveLength(1));
  await waitFor(() => expect(keysIn("Doing, 1")).toEqual(["DEMO-13"]));
  expect(backend.requests).toEqual([]);
});

test("drags a card to another column without opening it", async () => {
  backend.transitions = [to(REVIEW)];
  await openBoard();

  grab("DEMO-12");
  await waitFor(() => expect(column("Finished, 0").dataset.drop).toBe("blocked"));
  expect(column("Doing, 1").dataset.drop).toBe("allowed");
  drop("Doing, 1");

  expect(keysIn("Doing, 2")).toEqual(["DEMO-12", "DEMO-13"]);
  expect(selected()).toContain("DEMO-12");
  await waitFor(() =>
    expect(backend.requests).toEqual([["12", { field: "status", value: REVIEW }]]),
  );
  expect(screen.queryByRole("article")).toBeNull();
});

test("puts the card back when it is dropped where it cannot go", async () => {
  backend.transitions = [to(REVIEW)];
  await openBoard();

  for (const target of ["Finished, 0", "Open, 2", undefined]) {
    grab("DEMO-12");
    await waitFor(() => expect(column("Finished, 0").dataset.drop).toBe("blocked"));
    drop(target);
    expect(keysIn("Open, 2")).toEqual(["DEMO-11", "DEMO-12"]);
  }
  expect(backend.requests).toEqual([]);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("cancels dragging with Escape", async () => {
  const user = await openBoard();

  grab("DEMO-12");
  expect(document.querySelector(".ghost")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(document.querySelector(".ghost")).toBeNull();
  drop("Doing, 1");

  expect(keysIn("Open, 2")).toHaveLength(2);
  expect(screen.queryByRole("article")).toBeNull();
  // The next click counts again.
  await user.click(card("DEMO-12"));
  await screen.findByRole("article");
});

test("shows changes from a sync only after the drag", async () => {
  await openBoard();
  grab("DEMO-12");

  backend.lists = { "board:1": ["12", "13"] };
  await finishSync({ changed: { lists: [LIST] } });
  expect(keysIn("Open, 2")).toHaveLength(2);
  drop(undefined);

  expect(keysIn("Open, 1")).toEqual(["DEMO-12"]);
});

test("cancels the drop when a local read fails during a drag", async () => {
  backend.transitions = [to(REVIEW)];
  await openBoard();
  grab("DEMO-11");
  await failBoardRead();

  releaseOver("Doing, 1");
  await screen.findByText("The board could not be loaded");
  expect(backend.requests).toEqual([]);
});

test("forgets a move that still waits for Jira when the user cancels", async () => {
  backend.notLoaded.add("11");
  backend.transitions = [to(REVIEW)];
  let answer = () => {};
  backend.onLoad = () => new Promise<void>((resolve) => (answer = resolve));
  const user = await openBoard();

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  expect(keysIn("Doing, 2")).toContain("DEMO-11");
  await waitFor(() => expect(backend.loaded).toEqual(["11"]));
  await user.keyboard("{Escape}");
  expect(keysIn("Open, 2")).toContain("DEMO-11");

  await act(async () => answer());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(backend.requests).toEqual([]);
});

test("asks for the resolution only when the user is back from the other half", async () => {
  backend.notLoaded.add("11");
  backend.transitions = [to(REVIEW, { resolutions: [FIXED] })];
  const user = await openBoard();
  await user.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}{ArrowUp}");
  await screen.findByRole("article", { name: "DEMO-12" });
  let answer = () => {};
  backend.onLoad = () => new Promise<void>((resolve) => (answer = resolve));

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}w");
  await waitFor(() => expect(backend.loaded).toContain("11"));
  await act(async () => answer());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.keyboard("w");
  await screen.findByRole("dialog", { name: /^Resolution for/ });
});

test("takes a waiting move back by dragging the card home", async () => {
  backend.notLoaded.add("11");
  backend.onLoad = () => new Promise(() => {});
  const user = await openBoard();

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  expect(keysIn("Doing, 2")).toContain("DEMO-11");
  grab("DEMO-11");
  drop("Open, 1");

  expect(keysIn("Open, 2")).toContain("DEMO-11");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("forgets a waiting move when the user chooses another status meanwhile", async () => {
  backend.transitions = [to(REVIEW), to(STATUSES[2], { optional: [], hasUnknownForm: true })];
  let answer = () => {};
  backend.onLoad = () => new Promise<void>((resolve) => (answer = resolve));
  const user = await openBoard();
  grab("DEMO-11");
  drop("Finished, 0");
  await waitFor(() => expect(backend.loaded).toEqual(["11"]));

  await user.keyboard("s");
  await screen.findByRole("option", { name: "In Review" });
  await user.keyboard("review{Enter}");
  await waitFor(() => expect(keysIn("Doing, 2")).toContain("DEMO-11"));
  backend.transitions = [to(STATUSES[2])];
  await act(async () => answer());
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(backend.requests).toEqual([["11", { field: "status", value: REVIEW }]]);
});

test("takes a move back that is already being saved", async () => {
  backend.transitions = [to(REVIEW), to(STATUSES[0])];
  let save = () => {};
  backend.onSave = () => new Promise<void>((resolve) => (save = resolve));
  const user = await openBoard();

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  // Too late for Escape.
  await user.keyboard("{Escape}");
  expect(keysIn("Doing, 2")).toContain("DEMO-11");
  await user.keyboard("{Shift>}{ArrowLeft}{/Shift}");
  expect(keysIn("Open, 2")).toContain("DEMO-11");
  backend.onSave = () => undefined;
  await act(async () => save());

  await waitFor(() =>
    expect(backend.requests).toEqual([
      ["11", { field: "status", value: REVIEW }],
      ["11", { field: "status", value: STATUSES[0] }],
    ]),
  );
  expect(keysIn("Open, 2")).toContain("DEMO-11");
});

test("ends the drag with a right-click or when the release was missed", async () => {
  await openBoard();
  const pot = card("DEMO-12");
  grab("DEMO-12");
  fireEvent.contextMenu(pot);
  expect(document.querySelector(".ghost")).toBeNull();
  expect(screen.queryByRole("menu")).toBeNull();

  grab("DEMO-12");
  fireEvent.pointerMove(window, { buttons: 0, clientX: 60, clientY: 10 });
  expect(document.querySelector(".ghost")).toBeNull();
  expect(keysIn("Open, 2")).toHaveLength(2);
});

test("selects a card of another column when the last columns disappear", async () => {
  backend.issues = [...(backend.issues as Issue[]), issue(15, "Wash up", "done")];
  show(BOARD, ["11", "15"]);
  const user = await openBoard();
  await user.click(card("DEMO-15"));

  backend.boards = [{ ...BOARD, columns: BOARD.columns!.slice(0, 2) }];
  await finishSync({ changed: { lists: [LIST] } });
  expect(selected()).toContain("DEMO-11");
});

test("leaves Shift and the arrows to selected text in the open issue", async () => {
  const user = await openBoard();
  await user.keyboard("{Enter}");
  const heading = await screen.findByRole("heading", { name: "Order tea" });
  getSelection()!.selectAllChildren(heading);
  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  getSelection()!.removeAllRanges();

  expect(keysIn("Open, 2")).toContain("DEMO-11");
});

test("explains why a card could not move", async () => {
  backend.transitions = [to(STATUSES[2])];
  const user = await openBoard();
  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await screen.findByText('Jira does not allow DEMO-11 to move to "Doing".');
  expect(keysIn("Open, 2")).toContain("DEMO-11");

  backend.notLoaded.add("11");
  backend.loadError = "Could not reach Jira.";
  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await screen.findByText("Could not reach Jira.");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alert")).toBeNull();
});

const SCRUM: Board = {
  ...BOARD,
  kind: "scrum",
  sprints: [
    { id: "1", name: "Earl Grey", issueIds: ["11"], isShortened: false },
    { id: "2", name: "Darjeeling", issueIds: ["12", "13"], isShortened: false },
  ],
};

test("distinguishes an omitted sprint from an empty one", async () => {
  const [first, second] = SCRUM.sprints;
  show({ ...SCRUM, sprints: [first, { ...second, issueIds: [], isShortened: true }] }, ["11"]);
  backend.states = { "board:1": { ...SYNCED, isShortened: true } };
  const user = await openBoard();
  expect(screen.queryByRole("note")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Sprint: Earl Grey" }));
  await user.click(screen.getByRole("option", { name: "Darjeeling" }));
  screen.getByText("No cards loaded for this sprint");
  expect(screen.getByRole("note").textContent).toContain("1,000");
  expect(screen.queryByText("No issues in this sprint")).toBeNull();
});

test("keeps the board warning on older saved sprints without individual limits", async () => {
  show({ ...SCRUM, sprints: [{ ...SCRUM.sprints[0], issueIds: [] }] }, []);
  backend.states = { "board:1": { ...SYNCED, isShortened: true } };
  await openBoard(false);

  await screen.findByText("No cards loaded for this sprint");
  screen.getByText("Only 1,000 issues are shown on this board.");
});

test("shows one of several sprints and remembers the choice", async () => {
  show(SCRUM, ["11", "12", "13"]);
  const user = await openBoard();
  expect(keysIn("Open, 1")).toEqual(["DEMO-11"]);

  await user.click(screen.getByRole("button", { name: "Sprint: Earl Grey" }));
  await user.click(screen.getByRole("option", { name: "Darjeeling" }));
  expect(keysIn("Open, 1")).toEqual(["DEMO-12"]);
  expect(keysIn("Doing, 1")).toEqual(["DEMO-13"]);

  await user.keyboard("{Meta>}1{/Meta}");
  await user.click(await screen.findByRole("button", { name: "Kitchen board" }));
  await screen.findByRole("button", { name: "Sprint: Darjeeling" });
});

test("says when there is nothing to show and why", async () => {
  show({ ...SCRUM, sprints: [] }, []);
  await openBoard(false);
  await screen.findByText("No active sprint");

  backend.boards = [{ ...BOARD, columns: null }];
  backend.states = { "board:1": { ...SYNCED, synced: null, isLoading: true } };
  await finishSync({ changed: { lists: [LIST] } });
  await screen.findByText("Loading the board");

  backend.states = { "board:1": { ...SYNCED, synced: null, error: "No access" } };
  await finishSync({ changed: { lists: [LIST] } });
  await screen.findByText("The board could not be loaded");

  show(BOARD, []);
  backend.states = {};
  await finishSync({ changed: { lists: [LIST] } });
  await screen.findByText("No issues on this board");
});

const KITCHEN: Board = {
  ...BOARD,
  name: "Kitchen",
  columns: [
    { name: "To Do", statusIds: ["1"] },
    { name: "In Progress", statusIds: ["2"] },
    { name: "In Review", statusIds: ["4"] },
    { name: "Done", statusIds: ["3"] },
  ],
};

/** A project that has no board in Jira. */
async function openProject(ids = ["11", "12", "13"]) {
  backend.projects = [
    { id: "1", key: "KITCHEN", name: "Kitchen", isChosen: true, boards: [], releases: [] },
  ];
  backend.projectBoards = { "1": KITCHEN };
  backend.lists = { "project:1": ids };
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kitchen" }));
  await screen.findByRole("button", { name: "Board", pressed: false });
  return user;
}

test("shows a project as a board and keeps the filter and the selected issue", async () => {
  const user = await openProject();
  await user.keyboard("{End}");
  const chosen = selected().match(/DEMO-\d+/)![0];

  await user.click(screen.getByRole("button", { name: "Board" }));

  await screen.findByRole("group", { name: "To Do, 2" });
  screen.getByRole("group", { name: "Done, 0" });
  expect(keysIn("In Review, 1")).toEqual(["DEMO-13"]);
  expect(selected()).toContain(chosen);

  await user.keyboard("fmug");
  await screen.findByRole("group", { name: "To Do, 0" });
  await user.keyboard("{Enter}b");
  await screen.findByRole("button", { name: "Board", pressed: false });
  expect(screen.getAllByRole("option")).toHaveLength(1);
});

test("changes the status on the board of a project", async () => {
  const user = await openProject();
  await user.keyboard("b");
  await screen.findByRole("group", { name: "To Do, 2" });

  grab("DEMO-11");
  releaseOver("Done, 0");

  await waitFor(() => expect(keysIn("Done, 1")).toEqual(["DEMO-11"]));
});

async function startPendingMove() {
  backend.notLoaded.add("11");
  let answer = () => {};
  backend.onLoad = () => new Promise<void>((resolve) => (answer = resolve));
  const user = await openProject();
  await user.keyboard("b");
  await screen.findByRole("group", { name: "To Do, 2" });

  // The list started with the issue in review.
  await user.keyboard("{ArrowLeft}{Shift>}{ArrowRight}{/Shift}");
  await waitFor(() => expect(backend.loaded).toEqual(["11"]));
  return { user, answer };
}

test("finishes a move after the user has switched to the list", async () => {
  const { user, answer } = await startPendingMove();
  await user.keyboard("b");
  await screen.findByRole("button", { name: "Board", pressed: false });
  await act(async () => answer());

  await waitFor(() =>
    expect(backend.requests).toEqual([["11", { field: "status", value: STATUSES[1] }]]),
  );
});

test("says when a move cannot be finished without the board", async () => {
  backend.transitions = [to(STATUSES[1], { resolutions: [FIXED] })];
  const { user, answer } = await startPendingMove();
  await user.keyboard("{Meta>}1{/Meta}");
  await act(async () => answer());

  await screen.findByText(/DEMO-11 did not move to "In Progress"/);
  expect(backend.requests).toEqual([]);
});

test("keeps a selected card in sight after its priority moves it down the column", async () => {
  const many = Array.from({ length: 80 }, (_, i) => issue(i + 100, "Tea", "toDo"));
  backend.issues = many;
  localStorage.setItem(
    "arrangement:project:1",
    JSON.stringify({ sort: "priority", group: "none" }),
  );
  const user = await openProject(many.map(({ id }) => id));
  await user.keyboard("b");
  await screen.findByRole("group", { name: "To Do, 80" });
  expect(selected()).toContain("DEMO-100");

  await user.keyboard("p");
  await user.click(await screen.findByRole("option", { name: "Low" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(selected()).toContain("Low"));
  expect(selected()).toContain("DEMO-100");

  // Reading the same priority again leaves the user where they scrolled.
  const cards = () => column("To Do, 80").querySelector(".cards")!;
  fireEvent.scroll(cards(), { target: { scrollTop: 1600 } });
  backend.issues = backend.issues.map((issue) => ({ ...issue }));
  await finishSync({ changed: { lists: [{ kind: "project", id: "1" }] } });
  expect(cards().scrollTop).toBe(1600);
  await user.keyboard("{Meta>}1{/Meta}");
  await user.click(screen.getByRole("button", { name: "Kitchen" }));
  await screen.findByRole("group", { name: "To Do, 80" });
  expect(cards().scrollTop).toBe(1600);
});

test("sorts the board of a project and comes back to it as a board", async () => {
  backend.issues = (backend.issues as Issue[]).map((issue) =>
    issue.id === "12" ? { ...issue, due: "2026-12-05" } : issue,
  );
  const user = await openProject();
  await user.keyboard("b");
  await screen.findByRole("group", { name: "To Do, 2" });
  expect(keysIn("To Do, 2")).toEqual(["DEMO-11", "DEMO-12"]);

  await user.keyboard("v");
  const sorts = within(await screen.findByRole("group", { name: "Sort by" }));
  // The columns are the statuses already.
  const groupings = within(screen.getByRole("group", { name: "Group by" }));
  expect(groupings.queryByRole("option", { name: "Status" })).toBeNull();
  await user.click(sorts.getByRole("option", { name: "Due date" }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(keysIn("To Do, 2")).toEqual(["DEMO-12", "DEMO-11"]);

  await user.keyboard("{Meta>}1{/Meta}");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Board" })).toBeNull());
  await user.click(screen.getByRole("button", { name: "Kitchen" }));
  await screen.findByRole("group", { name: "To Do, 2" });
});

const REVIEWS: Board = {
  ...BOARD,
  columns: [
    { name: "Open", statusIds: ["1"] },
    { name: "Doing", statusIds: ["2"] },
    { name: "Review", statusIds: ["4"] },
    { name: "Finished", statusIds: ["3"] },
  ],
};

const shownColumns = () =>
  screen
    .getAllByRole("group")
    .filter((group) => group.dataset.column)
    .map((group) => group.getAttribute("aria-label"));
const hide = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name: `Hide ${name}` }));

/** What Jira has changed appears after a sync. */
async function changeColumns(columns: Board["columns"]) {
  backend.boards = [{ ...REVIEWS, columns }];
  await finishSync({ changed: { lists: [LIST] } });
}

test("hides columns with the keyboard and remembers it for the board", async () => {
  const user = await openBoard();

  await user.keyboard("hdoing{Enter}");
  expect(shownColumns()).toEqual(["Open, 2", "Finished, 0"]);
  const dialog = screen.getByRole("dialog", { name: "Show or hide columns" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  screen.getByText("1 hidden");
  // There is no card further to the right.
  await user.keyboard("{ArrowRight}");
  expect(selected()).toContain("DEMO-11");

  cleanup();
  await openBoard();
  expect(shownColumns()).toEqual(["Open, 2", "Finished, 0"]);
  cleanup();
  backend.session = { ...SESSION, account: "other example.atlassian.net" };
  await openBoard();
  expect(shownColumns()).toEqual(["Open, 2", "Doing, 1", "Finished, 0"]);
});

test("selects another card when its column is hidden, and brings the column back", async () => {
  const user = await openBoard();
  await user.keyboard("{ArrowRight} ");
  await screen.findByRole("complementary", { name: "Preview of DEMO-13" });

  hide("Doing");
  expect(selected()).toContain("DEMO-11");
  await screen.findByRole("complementary", { name: "Preview of DEMO-11" });
  expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Kitchen board" }));

  await user.click(screen.getByRole("button", { name: "Show Doing, 1" }));
  expect(shownColumns()).toEqual(["Open, 2", "Doing, 1", "Finished, 0"]);
  expect(selected()).toContain("DEMO-11");
  expect(screen.queryByRole("group", { name: "Hidden columns" })).toBeNull();
});

test("finds the way back when all columns are hidden", async () => {
  const user = await openBoard();
  for (const name of ["Open", "Doing", "Finished"]) hide(name);
  screen.getByText("All columns are hidden");
  await user.keyboard("{ArrowDown}{ArrowRight}{Shift>}{ArrowRight}{/Shift}{Enter} ");
  expect(screen.queryByRole("article")).toBeNull();

  await user.keyboard("hall{Enter}");
  expect(shownColumns()).toEqual(["Open, 2", "Doing, 1", "Finished, 0"]);
  // The last card that was selected.
  expect(selected()).toContain("DEMO-13");
});

test("keeps the open issue when its column is hidden", async () => {
  const user = await openBoard();
  await user.click(card("DEMO-13"));
  await screen.findByRole("heading", { name: "Find the mug" });
  hide("Doing");
  screen.getByRole("heading", { name: "Find the mug" });

  await user.keyboard("j");
  await screen.findByRole("heading", { name: "Order tea" });
});

test("moves a card past a hidden column with the keys", async () => {
  backend.transitions = STATUSES.map((status) => to(status));
  const user = await openBoard();
  hide("Doing");

  await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

  await waitFor(() => expect(keysIn("Finished, 1")).toEqual(["DEMO-11"]));
  expect(backend.requests).toEqual([["11", { field: "status", value: STATUSES[2] }]]);
});

test("drops a card on a hidden column and says where it is", async () => {
  backend.transitions = [to(STATUSES[2])];
  await openBoard();
  hide("Doing");
  hide("Finished");

  grab("DEMO-12");
  const row = (name: string) => screen.getByRole("button", { name });
  await waitFor(() => expect(row("Show Doing, 1").dataset.drop).toBe("blocked"));
  drop("Show Finished, 0");

  await screen.findByText('DEMO-12 is now in the hidden column "Finished"');
  row("Show Finished, 1");
  expect(keysIn("Open, 1")).toEqual(["DEMO-11"]);
  expect(screen.queryByRole("article")).toBeNull();
});

test("selects a card again that comes back from a hidden column", async () => {
  backend.transitions = [to(STATUSES[2], { resolutions: [FIXED] })];
  await openBoard();
  hide("Finished");

  grab("DEMO-11");
  drop("Show Finished, 0");
  const dialog = await screen.findByRole("dialog", { name: "Resolution for Done" });
  expect(card("DEMO-12").getAttribute("aria-selected")).toBe("true");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(keysIn("Open, 2")).toHaveLength(2);
  expect(selected()).toContain("DEMO-11");
});

test("says where a card is after its status leads to a hidden column", async () => {
  const user = await openBoard();
  hide("Finished");

  await user.keyboard("s");
  await screen.findByRole("option", { name: "Done" });
  await user.keyboard("done{Enter}");

  await screen.findByText('DEMO-11 is now in the hidden column "Finished"');
  expect(selected()).toContain("DEMO-12");
});

test("shows a match of the filter that is in a hidden column", async () => {
  const user = await openBoard();
  hide("Doing");
  await user.keyboard("fmug{Enter}");
  screen.getByRole("button", { name: "Show Doing, 1" });
  expect(shownColumns()).toEqual(["Open, 0", "Finished, 0"]);
});

test("keeps the choice when the columns change in Jira", async () => {
  show(REVIEWS, ["11", "12", "13", "14"]);
  await openBoard();
  hide("Review");
  hide("Finished");

  // One has a new name, "Doing" is gone and "Blocked" is new.
  await changeColumns([
    { name: "Open", statusIds: ["1"] },
    { name: "Checking", statusIds: ["4"] },
    { name: "Blocked", statusIds: ["6"] },
    { name: "Finished", statusIds: ["3"] },
  ]);
  screen.getByRole("button", { name: "Show Checking, 1" });
  screen.getByRole("button", { name: "Show Finished, 0" });
  expect(shownColumns()).toEqual(["Open, 2", "Blocked, 0"]);
});

test("keeps the choice while a column is missing or has other statuses", async () => {
  show(REVIEWS, ["11", "12", "13", "14"]);
  await openBoard();
  hide("Review");

  await changeColumns(REVIEWS.columns!.slice(0, 2));
  expect(shownColumns()).toEqual(["Open, 2", "Doing, 0"]);
  await changeColumns([
    { name: "Doing", statusIds: ["2"] },
    { name: "Review", statusIds: ["4", "7"] },
  ]);
  expect(shownColumns()).toEqual(["Doing, 0"]);
  // Little by little, everything about it changes.
  for (const review of [
    { name: "Checking", statusIds: ["4", "7"] },
    { name: "Checking", statusIds: ["8"] },
    { name: "Review", statusIds: ["8"] },
    { name: "Review", statusIds: ["4"] },
  ]) {
    await changeColumns([{ name: "Open", statusIds: ["1"] }, review]);
    expect(shownColumns()).toEqual(["Open, 2"]);
  }
  // A column that takes over the status of a hidden one stays.
  await changeColumns([{ name: "Doing", statusIds: ["2", "4"] }]);
  expect(shownColumns()).toEqual(["Doing, 1"]);
});

test("hides a column on the board of a project", async () => {
  const user = await openProject();
  await user.keyboard("b");
  await screen.findByRole("group", { name: "To Do, 2" });
  hide("Done");
  expect(shownColumns()).toEqual(["To Do, 2", "In Progress, 0", "In Review, 1"]);
});

const LANED: Board = {
  ...BOARD,
  swimlanes: {
    by: "queries",
    lanes: [
      { id: "7", name: "Urgent", issueIds: ["12"] },
      { id: "8", name: "Nothing here", issueIds: [] },
    ],
    rest: "Everything else",
  },
};

const lane = (name: string) => screen.queryByRole("button", { name });
const laneNames = () =>
  [...document.querySelectorAll("[data-toggle-lane]")].map(({ textContent }) => textContent);
const allKeys = () =>
  screen.getAllByRole("option").map((card) => card.textContent?.match(/DEMO-\d+/)?.[0]);

test("shows the swimlanes of Jira and moves through them with the keys", async () => {
  show(LANED, ["11", "12", "13", "14"]);
  const user = await openBoard();

  expect(laneNames()).toEqual(["Urgent 1", "Everything else 2"]);
  expect(allKeys()).toEqual(["DEMO-12", "DEMO-11", "DEMO-13"]);
  column("Open, 2");
  expect(selected()).toContain("DEMO-12");
  await user.keyboard("{ArrowDown}");
  expect(selected()).toContain("DEMO-11");
  await user.keyboard("{ArrowRight}");
  expect(selected()).toContain("DEMO-13");
});

test("collapses a lane and skips its cards", async () => {
  show(LANED, ["11", "12", "13"]);
  const user = await openBoard();

  await user.click(lane("Urgent 1")!);
  expect(allKeys()).toEqual(["DEMO-11", "DEMO-13"]);
  // Its cards still count.
  column("Open, 2");
  expect(selected()).toContain("DEMO-11");

  await user.keyboard("g");
  await user.click(await screen.findByRole("option", { name: /Urgent/ }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(allKeys()).toEqual(["DEMO-12", "DEMO-11", "DEMO-13"]);
});

test("changes the status of a card that is dropped on a column with lanes", async () => {
  show(LANED, ["11", "12", "13"]);
  await openBoard();

  grab("DEMO-12");
  drop("Finished, 0");

  await waitFor(() =>
    expect(backend.requests).toEqual([["12", expect.objectContaining({ field: "status" })]]),
  );
  expect(keysIn("Urgent, Finished")).toEqual(["DEMO-12"]);
  expect(laneNames()).toEqual(["Urgent 1", "Everything else 2"]);
});

test("turns the swimlanes off, groups by something else and remembers it", async () => {
  backend.issues = (backend.issues as Issue[]).map((issue) =>
    issue.id === "11" ? { ...issue, assignee: null } : issue,
  );
  show(LANED, ["11", "12", "13"]);
  const user = await openBoard();
  const choose = async (name: string) => {
    await user.keyboard("v");
    await user.click(await screen.findByRole("option", { name }));
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  };

  await choose("None");
  expect(laneNames()).toEqual([]);
  expect(keysIn("Open, 2")).toEqual(["DEMO-11", "DEMO-12"]);

  await choose("Assignee");
  expect(laneNames().at(-1)).toBe("Unassigned 1");
  await user.keyboard("{Meta>}1{/Meta}");
  await user.click(await screen.findByRole("button", { name: "Kitchen board" }));
  await screen.findByRole("button", { name: "Unassigned 1" });
});

test("a flagged issue is marked on its card and on its page", async () => {
  backend.issues = (backend.issues as Issue[]).map((issue) =>
    issue.id === "11" ? { ...issue, isFlagged: true } : issue,
  );
  await openBoard();
  const flagIn = (element: HTMLElement) => within(element).queryByRole("img", { name: "Flagged" });

  expect(flagIn(screen.getByRole("option", { name: /Order tea/ }))).not.toBeNull();
  expect(flagIn(screen.getByRole("option", { name: /Warm the pot/ }))).toBeNull();

  fireEvent.click(screen.getByText("Order tea"));
  expect(flagIn(await screen.findByRole("region", { name: "Open issue" }))).not.toBeNull();
});
