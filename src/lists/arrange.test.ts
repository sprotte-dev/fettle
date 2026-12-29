import { expect, test } from "vitest";
import type { Issue } from "../backend";
import { arrange, type Arrangement, type Rank } from "./arrange";

const BASE: Issue = {
  id: "9",
  key: "TEA-9",
  summary: "Order more tea",
  status: { id: "1", name: "To do", category: "toDo" },
  priority: { id: "10001", name: "Soon" },
  assignee: { id: "sam", name: "Sam Potter" },
  updated: "2026-12-01T10:00:00Z",
  isMine: false,
  kind: null,
  labels: [],
  parent: null,
  due: null,
  reporter: null,
  created: null,
  project: null,
  isComplete: true,
  hasCustomers: false,
};
const ISSUES: Issue[] = [
  BASE,
  {
    ...BASE,
    id: "10",
    key: "TEA-10",
    status: { id: "2", name: "In review", category: "inProgress" },
    priority: { id: "10000", name: "Now" },
    assignee: { id: "me", name: "Zoe" },
    isMine: true,
    due: "2027-01-31",
  },
  {
    ...BASE,
    id: "2",
    key: "POT-2",
    // Half a second later, which a comparison of the texts would get wrong.
    updated: "2026-12-01T10:00:00.5Z",
    assignee: null,
    priority: null,
    due: "2027-01-05",
  },
  { ...BASE, id: "3", key: "TEA-3", priority: null, isComplete: false },
];

/** Jira's own order, which does not have to follow the IDs. */
const rank: Rank = {
  priority: ({ id }) => ["10000", "10001"].indexOf(id),
  status: ({ id }) => ["2", "1"].indexOf(id),
  column: () => 0,
};
const arranged = (arrangement: Partial<Arrangement>) =>
  arrange(ISSUES, { sort: "opened", group: "none", ...arrangement }, rank).map(
    ({ title, issues }) => [title, ...issues.map(({ id }) => id)].filter(Boolean).join(" "),
  );

test("sorts issues, those without a value last", () => {
  expect(arranged({ sort: "opened" })).toEqual(["9 10 2 3"]);
  expect(arranged({ sort: "updated" })).toEqual(["2 9 10 3"]);
  expect(arranged({ sort: "priority" })).toEqual(["10 9 2 3"]);
  expect(arranged({ sort: "key" })).toEqual(["2 3 9 10"]);
  expect(arranged({ sort: "due" })).toEqual(["2 10 9 3"]);
});

test("groups issues and keeps their order in each group", () => {
  expect(arranged({ group: "status" })).toEqual(["In review 10", "To do 9 2 3"]);
  expect(arranged({ group: "assignee" })).toEqual(["Zoe 10", "Sam Potter 9 3", "Unassigned 2"]);
  expect(arranged({ group: "priority", sort: "key" })).toEqual([
    "Now 10",
    "Soon 9",
    "No priority 2",
    "Priority not loaded yet 3",
  ]);
});

test("keeps a priority named unknown separate from missing priorities", () => {
  const named = { ...BASE, priority: { id: "10001", name: "unknown" } };
  const groups = arrange([ISSUES[3], named, ISSUES[2]], { sort: "opened", group: "priority" }, rank);
  expect(groups.map(({ title }) => title)).toEqual(["unknown", "No priority", "Priority not loaded yet"]);
});
