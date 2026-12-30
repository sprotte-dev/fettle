// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { Column, Issue, Kind, Swimlanes } from "../backend";
import type { LaneGrouping } from "../lists/arrange";
import { issue, SAM } from "../testing";
import { fillColumns } from "./columns";
import { cardBeside, fillLanes, knownGrouping } from "./lanes";

const COLUMNS = [
  { name: "Open", statusIds: ["1"] },
  { name: "Doing", statusIds: ["2"] },
];
const RANK = { priority: () => 0, status: () => 0, column: () => 0 };
const SUBTASK: Kind = { id: "5", name: "Subtask", isSubtask: true };

const parent = (id: number) => ({ id: String(id), key: `DEMO-${id}`, summary: `Parent ${id}` });
const EPIC = issue(1, "Tea party", "toDo");
const STORY = { ...issue(2, "Bake a cake", "inProgress"), parent: parent(1) };
const BUTTER = { ...issue(3, "Buy butter", "toDo"), kind: SUBTASK, parent: parent(2) };
const OTHER = issue(4, "Sweep the floor", "toDo");

function lay(
  issues: Issue[],
  by: LaneGrouping,
  swimlanes: Swimlanes | null = null,
  hidden: Column[] = [],
) {
  const columns = fillColumns(COLUMNS, issues, new Map(), hidden);
  const lanes = fillLanes(columns, by, { swimlanes, issues, rank: RANK, fields: [] });
  return { columns, lanes };
}
const cardsIn = (...args: Parameters<typeof lay>) =>
  lay(...args).lanes.map(({ title, issues }) => `${title}: ${issues.map(({ id }) => id).join()}`);

test("puts subtasks and the card of their parent into one lane", () => {
  const issues = [OTHER, BUTTER, STORY, EPIC];
  expect(cardsIn(issues, "jira", { by: "story" })).toEqual([
    "DEMO-2 Bake a cake: 3,2",
    "Everything else: 4,1",
  ]);
  expect(cardsIn(issues, "jira", { by: "epic" })).toEqual([
    "DEMO-1 Tea party: 3,2,1",
    "No epic: 4",
  ]);
  expect(cardsIn(issues, "epic")).toEqual(["DEMO-1 Tea party: 3,2,1", "No epic: 4"]);
});

test("keeps the lanes when a column is hidden, and has none from Jira for the other cards only", () => {
  const issues = [OTHER, STORY, EPIC];
  expect(cardsIn(issues, "epic", null, [COLUMNS[1]])).toEqual([
    "DEMO-1 Tea party: 1",
    "No epic: 4",
  ]);
  expect(cardsIn([OTHER, EPIC], "jira", { by: "story" })).toEqual([]);
});

test("puts the issues of nobody first if Jira does", () => {
  const issues = [
    { ...EPIC, assignee: SAM },
    { ...OTHER, assignee: null },
  ];
  const by = (unassignedFirst: boolean) =>
    cardsIn(issues, "jira", { by: "assignee", unassignedFirst });
  expect(by(false)).toEqual(["Sam Potter: 1", "Unassigned: 4"]);
  expect(by(true)).toEqual(["Unassigned: 4", "Sam Potter: 1"]);
  issues.shift();
  expect(by(true)).toEqual(["Unassigned: 4"]);
});

test("goes to the card in the same lane, or else to the closest one", () => {
  const swimlanes: Swimlanes = {
    by: "queries",
    lanes: [
      { id: "1", name: "First", issueIds: ["10", "11", "20"] },
      { id: "2", name: "Second", issueIds: ["12"] },
    ],
    rest: "Third",
  };
  const issues = [
    ...[10, 11, 12].map((id) => issue(id, "Tea", "toDo")),
    ...[20, 21].map((id) => issue(id, "Tea", "inProgress")),
  ];
  const { columns, lanes } = lay(issues, "jira", swimlanes);
  const right = (index: number) => cardBeside(columns, lanes, { column: 0, index }, "right");
  expect(right(1)).toEqual({ column: 1, index: 0 });
  // The second lane has nothing there.
  expect(right(2)).toEqual({ column: 1, index: 1 });
  expect(cardBeside(columns, lanes, { column: 1, index: 0 }, "right")).toBeUndefined();
});

test("skips no column where only other lanes have cards", () => {
  const issues = [
    { ...issue(1, "Tea", "toDo"), assignee: SAM },
    { ...issue(2, "Tea", "inProgress"), assignee: null },
    { ...issue(3, "Tea", "done"), assignee: SAM },
  ];
  const statuses = [...COLUMNS, { name: "Done", statusIds: [issues[2].status.id] }];
  const columns = fillColumns(statuses, issues, new Map(), []);
  const lanes = fillLanes(columns, "assignee", { swimlanes: null, issues, rank: RANK, fields: [] });
  expect(cardBeside(columns, lanes, { column: 0, index: 0 }, "right")?.column).toBe(1);
});

test("has no lanes when Jira has none or a chosen field is gone", () => {
  const nothing = { swimlanes: null, fields: [] };
  expect(knownGrouping("jira", nothing)).toBe("none");
  expect(knownGrouping("field:7", nothing)).toBe("none");
  expect(knownGrouping("epic", nothing)).toBe("epic");
});
