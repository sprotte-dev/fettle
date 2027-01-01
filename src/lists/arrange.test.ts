import { expect, test } from "vitest";
import type { FieldValue, Issue, ListField } from "../backend";
import { arrange, byField, type Arrangement, type Rank } from "./arrange";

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
  creator: null,
  created: null,
  project: null,
  isComplete: true,
  hasCustomers: false,
  watching: null,
  isFlagged: false,
  impediment: null,
  others: {},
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
  const groups = arrange(
    [ISSUES[3], named, ISSUES[2]],
    { sort: "opened", group: "priority" },
    rank,
  );
  expect(groups.map(({ title }) => title)).toEqual([
    "unknown",
    "No priority",
    "Priority not loaded yet",
  ]);
});

const field = (id: string, name: string, type: ListField["type"]): ListField => ({
  id,
  name,
  type,
  projectId: null,
  isChosen: true,
});
const REVIEWER = field("7", "Reviewer", "people");
const POINTS = field("8", "Story points", "number");
const people = (...names: string[]): FieldValue => ({
  kind: "people",
  content: names.map((name) => ({ id: name, name })),
});
const points = (content: number): FieldValue => ({ kind: "number", content });
const WITH_FIELDS: Issue[] = [
  { ...BASE, id: "1", others: { 7: people("Sam", "Kim"), 8: points(2) } },
  { ...BASE, id: "2", others: { 7: null, 8: points(10) } },
  { ...BASE, id: "3", others: { 7: people("Sam"), 8: null } },
  { ...BASE, id: "4", others: { 7: people("Kim", "Sam"), 8: points(5) } },
  { ...BASE, id: "5" },
];
const byFields = (sort: Arrangement["sort"], group: Arrangement["group"]) =>
  arrange(WITH_FIELDS, { sort, group }, rank, [REVIEWER, POINTS]).map(({ title, issues }) =>
    [title, ...issues.map(({ id }) => id)].filter(Boolean).join(" "),
  );

test("sorts and groups by the fields that the user has chosen for lists", () => {
  expect(byFields(byField(POINTS), "none")).toEqual(["2 4 1 3 5"]);
  expect(byFields("opened", byField(REVIEWER))).toEqual([
    "Kim, Sam 1 4",
    "Sam 3",
    "No Reviewer 2",
    "Reviewer not loaded yet 5",
  ]);
  expect(byFields("opened", byField(POINTS))[0]).toBe("2 1");
});

test("keeps the same people together, even if they share a name", () => {
  const [a, b] = ["a", "b"].map((id) => ({ id, name: "Sam" }));
  const issues = [
    [a, b],
    [b, a],
  ].map((content, index) => ({
    ...BASE,
    id: `${index}`,
    others: { 7: { kind: "people" as const, content } },
  }));
  const arrangement: Arrangement = { sort: "opened", group: byField(REVIEWER) };
  expect(arrange(issues, arrangement, rank, [REVIEWER])).toHaveLength(1);
});

test("sorts the names in a field like people do", () => {
  const team = field("9", "Team", "text");
  const names = ["Zoe", "Team 10", "Özil", "Team 9"];
  const issues = names.map((content, index) => ({
    ...BASE,
    id: `${index}`,
    others: { 9: { kind: "text" as const, content } },
  }));
  const [{ issues: sorted }] = arrange(issues, { sort: byField(team), group: "none" }, rank, [
    team,
  ]);
  expect(sorted.map(({ id }) => names[Number(id)])).toEqual(["Özil", "Team 9", "Team 10", "Zoe"]);
  const groups = arrange(issues, { sort: "opened", group: byField(team) }, rank, [team]);
  expect(groups.map(({ title }) => title)).toEqual(["Özil", "Team 9", "Team 10", "Zoe"]);
});

test("keeps the order and shows no groups once the field is not chosen any more", () => {
  expect(byFields("field:gone", "field:gone")).toEqual(["1 2 3 4 5"]);
});
