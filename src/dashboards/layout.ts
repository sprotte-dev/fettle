// Where the lists of a dashboard are, and how they change their place.
import type { Dashboard, Source, Tile } from "../backend";
import type { Direction, Vertical } from "../shared/actions";
import { listKey } from "../shared/saved";

/** From top to bottom, in each column. */
export type Columns = Dashboard["columns"];

/** Also for a gap: 0 is above the first list of the column. */
export interface Slot {
  column: number;
  index: number;
}

/** How many issues a list can show at once. */
export const ROWS = [5, 10, 20];
const DEFAULT_ROWS = 10;

/** Every list is on a dashboard only once, so this names it. */
export const tileKey = ({ source }: Pick<Tile, "source">) => listKey(source);

export function findTile(columns: Columns, key: string | undefined): Slot | undefined {
  for (const [column, tiles] of columns.entries()) {
    const index = tiles.findIndex((tile) => tileKey(tile) === key);
    if (index >= 0) return { column, index };
  }
}

export const hasSource = (columns: Columns, source: Source) =>
  findTile(columns, listKey(source)) !== undefined;

/** Adds the list where there is more space. */
export function addTile(columns: Columns, source: Source): Columns {
  const heights = columns.map((tiles) => tiles.reduce((sum, { rows }) => sum + rows, 0));
  const shortest = heights.indexOf(Math.min(...heights));
  const tile: Tile = { source, rows: DEFAULT_ROWS };
  return columns.map((tiles, column) => (column === shortest ? [...tiles, tile] : tiles));
}

export const removeTile = (columns: Columns, source: Source): Columns =>
  columns.map((tiles) => tiles.filter((tile) => tileKey(tile) !== listKey(source)));

export const toggleTile = (columns: Columns, source: Source) =>
  (hasSource(columns, source) ? removeTile : addTile)(columns, source);

export const changeTile = (columns: Columns, key: string, change: Partial<Tile>): Columns =>
  columns.map((tiles) =>
    tiles.map((tile) => (tileKey(tile) === key ? { ...tile, ...change } : tile)),
  );

/** Puts a list into a gap. The same columns come back when that changes nothing. */
export function moveTile(columns: Columns, key: string, gap: Slot): Columns {
  const from = findTile(columns, key);
  if (!from) return columns;
  const isSameColumn = from.column === gap.column;
  if (isSameColumn && (gap.index === from.index || gap.index === from.index + 1)) return columns;
  const tile = columns[from.column][from.index];
  return columns.map((tiles, column) => {
    const next: (Tile | undefined)[] = [...tiles];
    if (column === from.column) next[from.index] = undefined;
    if (column === gap.column) next.splice(gap.index, 0, tile);
    return next.filter((tile) => tile !== undefined);
  });
}

/**
 * The gap in that direction. In a small window, the columns are on top of each other, and the second
 * one goes on where the first one ends.
 */
export function gapBeside(
  columns: Columns,
  { column, index }: Slot,
  to: Direction,
  isStacked: boolean,
): Slot | undefined {
  if (to === "left" || to === "right") {
    const other = column + (to === "left" ? -1 : 1);
    if (isStacked || !(other in columns)) return;
    return { column: other, index: Math.min(index, columns[other].length) };
  }
  const isUp = to === "up";
  if (isUp && index > 0) return { column, index: index - 1 };
  if (!isUp && index < columns[column].length - 1) return { column, index: index + 2 };
  const other = column + (isUp ? -1 : 1);
  if (!isStacked || !(other in columns)) return;
  return { column: other, index: isUp ? columns[other].length : 0 };
}

/** The list above or below. */
export function tileBeside(
  columns: Columns,
  { column, index }: Slot,
  to: Vertical,
  isStacked: boolean,
): Tile | undefined {
  const step = to === "up" ? -1 : 1;
  const next = columns[column][index + step];
  if (next || !isStacked) return next;
  return columns[column + step]?.at(to === "up" ? -1 : 0);
}
