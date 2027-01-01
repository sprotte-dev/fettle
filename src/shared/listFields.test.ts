import { expect, test } from "vitest";
import type { FieldType, FieldValue, Issue, ListField } from "../backend";
import { sortBy } from "../lists/arrange";
import { entriesIn, isGroupable, orderIn, shortText, valueIn } from "./listFields";

const ME = { id: "me", name: "Demo Person" };
const SAM = { id: "sam", name: "Sam Potter" };
const BASE: Issue = {
  id: "1",
  key: "TEA-1",
  summary: "Tea",
  status: { id: "1", name: "To Do", category: "toDo" },
  priority: null,
  assignee: null,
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

const field = (id: string, type: FieldType, name = "Field"): ListField => ({
  id,
  name,
  type,
  projectId: null,
  isChosen: true,
});
const withValue = (value: FieldValue | null): Issue => ({
  ...BASE,
  others: { "7": value },
});
const choices = (...names: string[]): FieldValue => ({
  kind: "choices",
  content: names.map((name, index) => ({ id: String(index), name })),
});

test("reads fields with their own place like any other", () => {
  const full: Issue = {
    ...BASE,
    reporter: SAM,
    due: "2027-01-31",
    parent: { id: "9", key: "DEMO-9", summary: "Kitchen" },
  };
  expect(valueIn(full, "reporter")).toEqual({ kind: "people", content: [SAM] });
  expect(valueIn(full, "duedate")).toEqual({ kind: "date", content: "2027-01-31" });
  expect(entriesIn(full, field("parent", "choice"))).toEqual([
    { key: "9", name: "DEMO-9 Kitchen" },
  ]);
});

test("does not confuse an empty field with one that is not loaded", () => {
  const old = { ...BASE, isComplete: false };
  for (const id of ["reporter", "parent", "duedate"]) {
    expect(valueIn(BASE, id)).toBeNull();
    expect(valueIn(old, id)).toBeUndefined();
  }
  expect(entriesIn(withValue(null), field("7", "text"))).toEqual([]);
  expect(entriesIn(BASE, field("7", "text"))).toBeUndefined();
});

test("splits a field into the values to filter and group by", () => {
  const entries = (value: FieldValue, type: FieldType) =>
    entriesIn(withValue(value), field("7", type, "Extra"));

  expect(entries({ kind: "people", content: [ME, SAM] }, "people")).toEqual([
    { key: ME.id, name: ME.name, person: ME },
    { key: SAM.id, name: SAM.name, person: SAM },
  ]);
  // The IDs of options differ between projects.
  expect(entries(choices("Red", "Blue"), "choices")).toEqual([
    { key: "Red", name: "Red" },
    { key: "Blue", name: "Blue" },
  ]);
  expect(entries(choices("Tea", "Green"), "cascade")).toEqual([
    { key: "Tea › Green", name: "Tea › Green" },
  ]);
  expect(entries({ kind: "number", content: 0 }, "number")).toEqual([{ key: "0", name: "0" }]);
  expect(entries({ kind: "date", content: "2027-01-31" }, "date")).toEqual([
    { key: "set", name: "With Extra" },
  ]);
});

test("does not group by values that hardly repeat", () => {
  const types: FieldType[] = ["date", "dateTime", "url", "text", "number", "people"];
  expect(types.filter((type) => isGroupable(field("7", type)))).toEqual([
    "text",
    "number",
    "people",
  ]);
});

/** In the order in which a list shows them. */
const sorted = (type: FieldType, values: (FieldValue | null)[]) =>
  sortBy(values, (value) => orderIn(withValue(value), field("7", type)));

test("sorts high numbers and early days first, and empty fields last", () => {
  const number = (content: number): FieldValue => ({ kind: "number", content });
  expect(sorted("number", [null, number(2), number(10), number(-1)])).toEqual([
    number(10),
    number(2),
    number(-1),
    null,
  ]);
  const date = (content: string): FieldValue => ({ kind: "date", content });
  expect(sorted("date", [date("2027-02-01"), null, date("2026-12-31")])).toEqual([
    date("2026-12-31"),
    date("2027-02-01"),
    null,
  ]);
});

test("names a number in a row and shortens a day", () => {
  expect(shortText({ kind: "number", content: 5 }, field("7", "number", "Story points"))).toBe(
    "Story points 5",
  );
  expect(shortText({ kind: "date", content: "2001-01-31" }, field("7", "date"))).toBe(
    "31 Jan 2001",
  );
  expect(shortText({ kind: "time", content: "2001-01-31T12:00:00" }, field("7", "dateTime"))).toBe(
    "31 Jan 2001",
  );
  expect(shortText(choices("Red", "Blue"), field("7", "choices"))).toBe("Red, Blue");
});
