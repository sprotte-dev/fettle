import { expect, test } from "vitest";
import type { Rank } from "../lists/arrange";
import type { Issue } from "../backend";
import { filterIssues, filterOptions, NO_FILTER, type Filter } from "./filter";

const BASE: Issue = {
  id: "1",
  key: "TEA-1",
  summary: "Order more tea for the kettle",
  status: { id: "1", name: "To do", category: "toDo" },
  priority: { id: "2", name: "High" },
  assignee: { id: "sam", name: "Sam Potter" },
  updated: "2026-12-01T10:00:00Z",
  isMine: false,
  kind: { id: "1", name: "Task", isSubtask: false },
  labels: ["kitchen", "urgent"],
  parent: null,
  due: null,
  reporter: null,
  created: null,
  project: null,
  isComplete: true,
  hasCustomers: false,
};

const KETTLE: Issue = {
  ...BASE,
  id: "2",
  key: "KITCHEN-2",
  summary: "Kettle does not whistle",
  status: { id: "4", name: "Done", category: "done" },
  priority: { id: "1", name: "Highest" },
  assignee: null,
  kind: { id: "2", name: "Bug", isSubtask: false },
  labels: [],
};
/** From another project, whose status has the same name but another ID. */
const POT: Issue = {
  ...BASE,
  id: "3",
  key: "POT-3",
  summary: "Warm the pot",
  kind: KETTLE.kind,
  status: { id: "99", name: "To do", category: "toDo" },
  priority: null,
  labels: ["kitchen"],
};
/** Saved by an older version of Fettle. */
const OLD: Issue = {
  ...BASE,
  id: "4",
  key: "OLD-4",
  status: { id: "3", name: "In progress", category: "inProgress" },
  priority: null,
  kind: null,
  labels: [],
  isComplete: false,
};
const ISSUES = [BASE, KETTLE, POT, OLD];

const found = (filter: Partial<Filter>) =>
  filterIssues(ISSUES, { ...NO_FILTER, ...filter }).map(({ id }) => id);

test("keeps everything, in order, without a filter", () => {
  expect(filterIssues(ISSUES, NO_FILTER)).toBe(ISSUES);
  expect(found({ text: "  " })).toEqual(["1", "2", "3", "4"]);
});

test("finds every word of the text in the key or summary", () => {
  expect(found({ text: "TEA-1 order" })).toEqual(["1"]);
  expect(found({ text: "coffee" })).toEqual([]);
});

test("needs one of the values of a field, and all fields", () => {
  expect(found({ status: ["To do", "Done"] })).toEqual(["1", "2", "3"]);
  expect(found({ label: ["kitchen"] })).toEqual(["1", "3"]);
  expect(found({ label: ["kitchen"], priority: ["High"] })).toEqual(["1"]);
  expect(found({ type: ["Bug"], text: "kettle" })).toEqual(["2"]);
});

test("finds issues without a value, but not those whose value is unknown", () => {
  expect(found({ assignee: [""] })).toEqual(["2"]);
  expect(found({ priority: [""] })).toEqual(["3"]);
  expect(found({ label: [""] })).toEqual(["2"]);
});

test("offers each value once, statuses and priorities in their own order", () => {
  const rank: Rank = {
    priority: ({ id }) => Number(id),
    status: ({ name }) => ["In progress", "To do", "Done"].indexOf(name),
    column: () => 0,
  };
  const names = (field: Parameters<typeof filterOptions>[1]) =>
    filterOptions(ISSUES, field, rank).map(({ name }) => name);

  expect(names("status")).toEqual(["In progress", "To do", "Done"]);
  expect(names("priority")).toEqual(["No priority", "Highest", "High"]);
  expect(names("assignee")).toEqual(["Unassigned", "Sam Potter"]);
  expect(names("label")).toEqual(["No label", "kitchen", "urgent"]);
});
