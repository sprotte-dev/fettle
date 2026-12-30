import { expect, test } from "vitest";
import type { Source } from "../backend";
import type { Direction } from "../shared/actions";
import {
  addTile,
  gapBeside,
  moveTile,
  removeTile,
  tileBeside,
  tileKey,
  type Columns,
} from "./layout";

const project = (id: string): Source => ({ kind: "project", id });
const columnsOf = (...columns: string[]): Columns =>
  columns.map((ids) => ids.split("").map((id) => ({ source: project(id), rows: 10 })));
/** One word per column. */
const shown = (columns: Columns) =>
  columns.map((tiles) => tiles.map((tile) => tileKey(tile).at(-1)).join(""));

test("a new list goes where there is more space", () => {
  let columns = columnsOf("", "");
  for (const id of "abc") columns = addTile(columns, project(id));
  expect(shown(columns)).toEqual(["ac", "b"]);
  columns[1][0].rows = 20;
  columns[0].forEach((tile) => (tile.rows = 5));
  expect(shown(addTile(columns, project("d")))).toEqual(["acd", "b"]);
  expect(shown(removeTile(columns, project("a")))).toEqual(["c", "b"]);
});

test("moves a list into every gap", () => {
  const columns = columnsOf("abc", "de");
  const to = (key: string, column: number, index: number) =>
    shown(moveTile(columns, `project:${key}`, { column, index }));
  expect(to("a", 0, 2)).toEqual(["bac", "de"]);
  expect(to("a", 0, 3)).toEqual(["bca", "de"]);
  expect(to("c", 0, 0)).toEqual(["cab", "de"]);
  expect(to("b", 1, 1)).toEqual(["ac", "dbe"]);
  expect(to("e", 0, 3)).toEqual(["abce", "d"]);
  // Next to itself, nothing changes.
  for (const index of [1, 2]) {
    expect(moveTile(columns, "project:b", { column: 0, index })).toBe(columns);
  }
});

test("the keyboard moves a list by one place", () => {
  const columns = columnsOf("abc", "d");
  const move = (column: number, index: number, to: Direction, isStacked = false) => {
    const gap = gapBeside(columns, { column, index }, to, isStacked);
    return gap && shown(moveTile(columns, tileKey(columns[column][index]), gap));
  };
  expect(move(0, 1, "up")).toEqual(["bac", "d"]);
  expect(move(0, 1, "down")).toEqual(["acb", "d"]);
  expect(move(0, 2, "right")).toEqual(["ab", "dc"]);
  expect(move(1, 0, "left")).toEqual(["dabc", ""]);
  expect(move(0, 0, "up")).toBeUndefined();
  expect(move(0, 2, "down")).toBeUndefined();
  expect(move(0, 0, "left")).toBeUndefined();

  // On top of each other, the columns are one.
  expect(move(0, 2, "down", true)).toEqual(["ab", "cd"]);
  expect(move(1, 0, "up", true)).toEqual(["abcd", ""]);
  expect(move(0, 0, "right", true)).toBeUndefined();
  expect(tileKey(tileBeside(columns, { column: 0, index: 2 }, "down", true)!)).toBe("project:d");
  expect(tileKey(tileBeside(columns, { column: 1, index: 0 }, "up", true)!)).toBe("project:c");
  expect(tileBeside(columns, { column: 0, index: 2 }, "down", false)).toBeUndefined();
});
